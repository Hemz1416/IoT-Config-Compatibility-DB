import { NextRequest, NextResponse } from "next/server";
import { pool, dbError } from "@/lib/db";

const devicesSql = `SELECT d.device_id, d.model_name, m.name AS manufacturer_name,
       dt.type_name AS device_type, d.microcontroller, d.operating_voltage,
       d.logic_level_voltage, d.clock_speed_mhz, d.flash_memory_kb,
       d.sram_kb, d.gpio_count, d.analog_pins_count, d.status
FROM devices d
JOIN manufacturers m ON d.manufacturer_id = m.manufacturer_id
JOIN device_types dt ON d.device_type_id = dt.device_type_id
ORDER BY d.device_id;`;

const deleteSql = "DELETE FROM devices WHERE device_id = $1;";

const insertSql = `INSERT INTO devices (manufacturer_id, device_type_id, model_name, microcontroller, operating_voltage, logic_level_voltage, clock_speed_mhz, flash_memory_kb, sram_kb, gpio_count, analog_pins_count, status)
VALUES (1, 1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
RETURNING *;`;

export async function GET() {
  try {
    const devices = await pool.query(devicesSql);
    const components = await pool.query(`
      SELECT c.*, m.name AS manufacturer_name
      FROM components c
      LEFT JOIN manufacturers m ON c.manufacturer_id = m.manufacturer_id
      ORDER BY c.component_id;
    `);
    return NextResponse.json({
      sql: devicesSql,
      devices: devices.rows,
      components: components.rows,
    });
  } catch (error) {
    return dbError(error);
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json();

  try {
    if (body.action === "delete") {
      const { rowCount } = await pool.query(deleteSql, [body.device_id]);
      if (!rowCount) {
        return NextResponse.json({ error: "Device not found" }, { status: 404 });
      }
      const { rows } = await pool.query(devicesSql);
      return NextResponse.json({ success: true, sql: deleteSql, devices: rows });
    }

    // The table's CHECK, UNIQUE and NOT NULL constraints reject bad values.
    const inserted = await pool.query(insertSql, [
      body.model_name || null,
      body.microcontroller || "Custom SoC",
      body.operating_voltage,
      body.logic_level_voltage,
      Number(body.clock_speed_mhz) || 160,
      Number(body.flash_memory_kb) || 4096,
      Number(body.sram_kb) || 512,
      Number(body.gpio_count) || 24,
      Number(body.analog_pins_count) || 6,
      body.status || "PROTOTYPE",
    ]);
    const { rows } = await pool.query(devicesSql);
    return NextResponse.json({
      success: true,
      sql: insertSql,
      device: inserted.rows[0],
      devices: rows,
    });
  } catch (error) {
    return dbError(error);
  }
}
