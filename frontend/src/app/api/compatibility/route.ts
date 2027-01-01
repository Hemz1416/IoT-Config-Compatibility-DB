import { NextRequest, NextResponse } from "next/server";
import { pool, dbError, checkVoltage } from "@/lib/db";

const viewSql = `SELECT compatibility_id, device_model, device_manufacturer,
       device_logic_voltage, component_name, component_category,
       component_interface, component_logic_voltage, compatibility_status,
       voltage_compatible, logic_level_compatible, library_name,
       firmware_version, notes
FROM v_device_compatibility_overview
ORDER BY compatibility_id;`;

const havingSql = `SELECT d.model_name AS device_model, m.name AS manufacturer,
       COUNT(dp.protocol_id) AS supported_protocols_count,
       STRING_AGG(p.protocol_name, ', ' ORDER BY p.protocol_name) AS protocols_list
FROM devices d
JOIN manufacturers m ON d.manufacturer_id = m.manufacturer_id
JOIN device_protocols dp ON d.device_id = dp.device_id
JOIN communication_protocols p ON dp.protocol_id = p.protocol_id
GROUP BY d.device_id, d.model_name, m.name
HAVING COUNT(dp.protocol_id) >= 4
ORDER BY supported_protocols_count DESC;`;

const correlatedSql = `SELECT d.device_id, d.model_name, m.name AS manufacturer, d.clock_speed_mhz,
       (SELECT ROUND(AVG(d2.clock_speed_mhz), 1) FROM devices d2
        WHERE d2.manufacturer_id = d.manufacturer_id) AS avg_manufacturer_mhz,
       d.flash_memory_kb
FROM devices d
JOIN manufacturers m ON d.manufacturer_id = m.manufacturer_id
WHERE d.clock_speed_mhz >= (SELECT AVG(d2.clock_speed_mhz) FROM devices d2
                            WHERE d2.manufacturer_id = d.manufacturer_id)
ORDER BY d.device_id;`;

const statusSql = `SELECT compatibility_status, COUNT(*) AS total_evaluations,
       ROUND(COUNT(*) * 100.0 / (SELECT COUNT(*) FROM compatibility), 1) AS percentage
FROM compatibility
GROUP BY compatibility_status
ORDER BY total_evaluations DESC, compatibility_status;`;

const insertSql = `INSERT INTO compatibility (device_id, component_id, compatibility_status, voltage_compatible, logic_level_compatible, notes)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING *;`;

export async function GET() {
  try {
    const compatibility = await pool.query(viewSql);
    const statusBreakdown = await pool.query(statusSql);
    const havingResults = await pool.query(havingSql);
    const correlatedResults = await pool.query(correlatedSql);
    return NextResponse.json({
      sql: viewSql,
      compatibility: compatibility.rows,
      statusBreakdown: statusBreakdown.rows,
      havingResults: havingResults.rows,
      correlatedResults: correlatedResults.rows,
    });
  } catch (error) {
    return dbError(error);
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json();

  try {
    const device = (
      await pool.query("SELECT * FROM devices WHERE device_id = $1", [body.device_id])
    ).rows[0];
    const component = (
      await pool.query("SELECT * FROM components WHERE component_id = $1", [body.component_id])
    ).rows[0];
    if (!device || !component) {
      return NextResponse.json({ error: "Invalid device or component" }, { status: 400 });
    }

    const { ok, verdict } = checkVoltage(device, component);
    const inserted = await pool.query(insertSql, [
      device.device_id,
      component.component_id,
      ok ? "COMPATIBLE" : "REQUIRES_LEVEL_SHIFTER",
      ok,
      Number(device.logic_level_voltage) === Number(component.logic_level_voltage),
      body.notes || verdict,
    ]);
    const { rows } = await pool.query(viewSql);
    return NextResponse.json({
      success: true,
      sql: insertSql,
      safetyVerdict: verdict,
      entry: inserted.rows[0],
      compatibility: rows,
    });
  } catch (error) {
    return dbError(error);
  }
}
