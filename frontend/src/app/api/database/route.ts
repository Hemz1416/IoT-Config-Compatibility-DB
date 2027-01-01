import { NextResponse } from "next/server";
import { pool, dbError } from "@/lib/db";

const tables = [
  {
    name: "manufacturers",
    order: 1,
    normalForm: "3NF",
    primaryKey: "manufacturer_id (SERIAL PK)",
    foreignKeys: "None (Root Parent Entity)",
    constraints: "UNIQUE (name), NOT NULL (name, created_at)",
    sql: "SELECT manufacturer_id, name, website, country, created_at FROM manufacturers ORDER BY manufacturer_id;",
  },
  {
    name: "device_types",
    order: 2,
    normalForm: "3NF",
    primaryKey: "device_type_id (SERIAL PK)",
    foreignKeys: "None (Classification Lookup Entity)",
    constraints: "UNIQUE (type_name), NOT NULL (type_name)",
    sql: "SELECT device_type_id, type_name, description FROM device_types ORDER BY device_type_id;",
  },
  {
    name: "devices",
    order: 3,
    normalForm: "3NF",
    primaryKey: "device_id (SERIAL PK)",
    foreignKeys:
      "manufacturer_id -> manufacturers (ON DELETE RESTRICT), device_type_id -> device_types (ON DELETE RESTRICT)",
    constraints:
      "UNIQUE (model_name), chk_devices_operating_voltage (0 < V <= 48), chk_devices_logic_level_voltage (0 < V <= 12), chk_devices_status",
    sql: "SELECT device_id, manufacturer_id, device_type_id, model_name, microcontroller, operating_voltage, logic_level_voltage, clock_speed_mhz, flash_memory_kb, sram_kb, gpio_count, analog_pins_count, status FROM devices ORDER BY device_id;",
  },
  {
    name: "components",
    order: 4,
    normalForm: "3NF",
    primaryKey: "component_id (SERIAL PK)",
    foreignKeys:
      "manufacturer_id -> manufacturers (ON DELETE SET NULL)",
    constraints:
      "chk_components_voltage_min (> 0), chk_components_voltage_max (max >= min), chk_components_logic_level (> 0), ALTER TABLE ADD COLUMN datasheet_url",
    sql: "SELECT component_id, manufacturer_id, component_name, category, operating_voltage_min, operating_voltage_max, logic_level_voltage, current_draw_ma, interface_type, datasheet_url FROM components ORDER BY component_id;",
  },
  {
    name: "communication_protocols",
    order: 5,
    normalForm: "3NF",
    primaryKey: "protocol_id (SERIAL PK)",
    foreignKeys: "None",
    constraints:
      "UNIQUE (protocol_name), chk_protocols_layer IN ('Physical/DataLink', 'Network/Transport', 'Application', 'Hardware Bus'), chk_protocols_data_rate (> 0)",
    sql: "SELECT protocol_id, protocol_name, protocol_layer, standard, max_data_rate_kbps FROM communication_protocols ORDER BY protocol_id;",
  },
  {
    name: "device_protocols",
    order: 6,
    normalForm: "3NF",
    primaryKey: "(device_id, protocol_id) [Composite PK]",
    foreignKeys:
      "device_id -> devices (ON DELETE CASCADE), protocol_id -> communication_protocols (ON DELETE RESTRICT)",
    constraints: "Composite PK (device_id, protocol_id), is_native_support BOOLEAN NOT NULL",
    sql: "SELECT dp.device_id, d.model_name AS device_model, dp.protocol_id, p.protocol_name, dp.is_native_support FROM device_protocols dp JOIN devices d ON dp.device_id = d.device_id JOIN communication_protocols p ON dp.protocol_id = p.protocol_id ORDER BY dp.device_id, dp.protocol_id;",
  },
  {
    name: "firmware",
    order: 7,
    normalForm: "3NF",
    primaryKey: "firmware_id (SERIAL PK)",
    foreignKeys: "device_id -> devices (ON DELETE CASCADE)",
    constraints:
      "uq_firmware_device_version_runtime UNIQUE (device_id, version_tag, runtime_environment)",
    sql: "SELECT firmware_id, device_id, version_tag, runtime_environment, release_date, is_recommended FROM firmware ORDER BY firmware_id;",
  },
  {
    name: "libraries",
    order: 8,
    normalForm: "3NF",
    primaryKey: "library_id (SERIAL PK)",
    foreignKeys: "None",
    constraints:
      "uq_libraries_name_runtime UNIQUE (library_name, runtime_environment)",
    sql: "SELECT library_id, library_name, runtime_environment, latest_version, license, repository_url FROM libraries ORDER BY library_id;",
  },
  {
    name: "device_components",
    order: 9,
    normalForm: "3NF",
    primaryKey: "device_component_id (SERIAL PK)",
    foreignKeys:
      "device_id -> devices (ON DELETE CASCADE), component_id -> components (ON DELETE CASCADE)",
    constraints:
      "uq_device_components_pair UNIQUE (device_id, component_id), chk_device_components_status IN ('VERIFIED', 'EXPERIMENTAL', 'UNTESTED', 'FAILED')",
    sql: "SELECT device_component_id, device_id, component_id, default_bus_or_pin, tested_status FROM device_components ORDER BY device_component_id;",
  },
  {
    name: "compatibility",
    order: 10,
    normalForm: "3NF",
    primaryKey: "compatibility_id (SERIAL PK)",
    foreignKeys:
      "device_id -> devices (CASCADE), component_id -> components (CASCADE), library_id -> libraries (SET NULL), firmware_id -> firmware (SET NULL)",
    constraints:
      "uq_compatibility_matrix UNIQUE (device_id, component_id, library_id, firmware_id), chk_compatibility_status",
    sql: "SELECT compatibility_id, device_id, component_id, library_id, firmware_id, compatibility_status, voltage_compatible, logic_level_compatible, notes, verified_date FROM compatibility ORDER BY compatibility_id;",
  },
  {
    name: "configuration_notes",
    order: 11,
    normalForm: "3NF + Vector(384)",
    primaryKey: "note_id (SERIAL PK)",
    foreignKeys:
      "device_id -> devices (ON DELETE CASCADE), component_id -> components (ON DELETE CASCADE)",
    constraints:
      "chk_config_notes_type, HNSW Index idx_config_notes_embedding_hnsw (vector_cosine_ops), Trigger trg_config_notes_updated_at",
    sql: "SELECT note_id, device_id, component_id, title, note_type, vector_dims(embedding) AS vector_dims, LEFT(embedding::text, 40) AS embedding_preview, updated_at FROM configuration_notes ORDER BY note_id;",
  },
];

const views = [
  {
    name: "v_device_compatibility_overview",
    description:
      "6-Table Join (compatibility + devices + manufacturers + components + libraries + firmware) providing a human-readable electrical & software compatibility matrix.",
    sql: "SELECT * FROM v_device_compatibility_overview;",
  },
  {
    name: "v_device_protocol_summary",
    description:
      "4-Table Aggregation View (devices + manufacturers + device_protocols + communication_protocols) listing the protocols each board supports.",
    sql: "SELECT * FROM v_device_protocol_summary;",
  },
  {
    name: "v_active_devices_catalog",
    description:
      "Filtered Hardware Catalog View returning only ACTIVE IoT compute boards with vendor metadata and pin/memory specifications.",
    sql: "SELECT * FROM v_active_devices_catalog;",
  },
];

export async function GET() {
  try {
    const withRows = async <T extends { sql: string }>(item: T) => {
      const { rows } = await pool.query(item.sql);
      return { ...item, rowCount: rows.length, rows };
    };
    const liveTables = await Promise.all(tables.map(withRows));
    const liveViews = await Promise.all(views.map(withRows));
    return NextResponse.json({
      totalRows: liveTables.reduce((total, table) => total + table.rowCount, 0),
      tables: liveTables,
      views: liveViews,
    });
  } catch (error) {
    return dbError(error);
  }
}
