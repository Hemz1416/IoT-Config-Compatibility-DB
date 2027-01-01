import { NextRequest, NextResponse } from "next/server";
import { pool, dbError, checkVoltage, normalizeQueryText, toVector } from "@/lib/db";

// $1 is the query's own vector, or the note to compare with when nothing was typed.
const searchSql = (typed: boolean) => `WITH query_vector AS (
    ${typed ? "SELECT $1::vector AS embedding" : "SELECT embedding FROM configuration_notes WHERE note_id = $1"}
)
SELECT
    cn.note_id,
    d.model_name AS target_device,
    comp.component_name AS target_component,
    cn.title,
    cn.note_type,
    ROUND((1 - (cn.embedding <=> qv.embedding))::numeric, 4) AS cosine_similarity_score,
    cn.content,
    cn.updated_at
FROM configuration_notes cn
CROSS JOIN query_vector qv
LEFT JOIN devices d ON cn.device_id = d.device_id
LEFT JOIN components comp ON cn.component_id = comp.component_id
ORDER BY cn.embedding <=> qv.embedding ASC
LIMIT 4;`;

// Matching the old content stops two people overwriting each other's edits.
const updateSql = `UPDATE configuration_notes
SET content = $1, embedding = $2::vector
WHERE note_id = $3 AND content = $4
RETURNING note_id, title, content, updated_at;`;

export async function GET(req: NextRequest) {
  const q = normalizeQueryText(req.nextUrl.searchParams.get("q") || "").trim();
  const anchorId = Number(req.nextUrl.searchParams.get("anchor") || 1);
  const sql = searchSql(Boolean(q));
  const queryVector = q ? toVector(q) : null;

  try {
    const { rows } = await pool.query(sql, [queryVector ?? anchorId]);
    return NextResponse.json({
      sql,
      queryVectorPreview: queryVector ? `${queryVector.slice(0, 60)}... (384 dims)` : "",
      hybridAnalysis: q ? await analyzePair(q) : null,
      notes: rows,
    });
  } catch (error) {
    return dbError(error);
  }
}

/** If the question names a board and a component, look up how they work together. */
async function analyzePair(q: string) {
  const devices = (await pool.query("SELECT * FROM devices ORDER BY device_id")).rows;
  const components = (await pool.query("SELECT * FROM components ORDER BY component_id")).rows;

  const matchedDevice = devices.find((d) => {
    const m = d.model_name.toLowerCase();
    if (q.includes("esp32") && m.includes("esp32")) return true;
    if ((q.includes("uno") || q.includes("arduino")) && m.includes("uno")) return true;
    if ((q.includes("pico") || q.includes("raspberry")) && m.includes("pico")) return true;
    if (q.includes("stm32") && m.includes("stm32")) return true;
    if (q.includes("esp8266") && m.includes("esp8266")) return true;
    if (q.includes("nano") && m.includes("nano")) return true;
    return q.includes(m);
  });

  const matchedComponent = components.find((c) => {
    const cn = c.component_name.toLowerCase();
    if ((q.includes("mpu-6050") || q.includes("mpu6050") || q.includes("imu") || q.includes("accelerometer")) && cn.includes("mpu-6050")) return true;
    if ((q.includes("bme280") || q.includes("bosch") || q.includes("pressure")) && cn.includes("bme280")) return true;
    if ((q.includes("dht22") || q.includes("am2302") || q.includes("humidity")) && cn.includes("dht22")) return true;
    if ((q.includes("ssd1306") || q.includes("oled") || q.includes("display")) && cn.includes("ssd1306")) return true;
    if ((q.includes("relay") || q.includes("actuator")) && cn.includes("relay")) return true;
    return q.includes(cn);
  });
  if (!matchedDevice || !matchedComponent) return null;

  const pair = [matchedDevice.device_id, matchedComponent.component_id];
  const existing = (
    await pool.query(
      `SELECT compatibility_status, notes FROM compatibility
       WHERE device_id = $1 AND component_id = $2 ORDER BY compatibility_id LIMIT 1`,
      pair
    )
  ).rows[0];
  const wiring = (
    await pool.query(
      "SELECT default_bus_or_pin FROM device_components WHERE device_id = $1 AND component_id = $2",
      pair
    )
  ).rows[0];

  const { ok, verdict } = checkVoltage(matchedDevice, matchedComponent);
  const status =
    existing?.compatibility_status ??
    (!ok
      ? "REQUIRES_LEVEL_SHIFTER"
      : matchedComponent.interface_type.includes("1-Wire")
      ? "REQUIRES_PULLUP_RESISTOR"
      : "COMPATIBLE");

  let defaultPinout = wiring?.default_bus_or_pin || "";
  if (!defaultPinout) {
    if (matchedComponent.interface_type.includes("I2C")) {
      if (matchedDevice.model_name.includes("ESP32")) {
        defaultPinout = "I2C Bus (SDA=GPIO21, SCL=GPIO22, VCC=3V3, GND=GND, I2C Addr=0x68/0x3C)";
      } else if (matchedDevice.model_name.includes("Uno")) {
        defaultPinout = "I2C Bus (SDA=A4, SCL=A5, VCC=5V/3V3, GND=GND)";
      } else if (matchedDevice.model_name.includes("Pico")) {
        defaultPinout = "I2C0 Bus (SDA=GP4, SCL=GP5, VCC=3V3, GND=GND)";
      } else {
        defaultPinout = `I2C Bus (${matchedComponent.interface_type})`;
      }
    } else {
      defaultPinout = `${matchedComponent.interface_type} standard GPIO pins`;
    }
  }

  return {
    device: matchedDevice,
    component: matchedComponent,
    compatibilityStatus: status,
    safetyVerdict: verdict,
    pinoutGuide: defaultPinout,
    engineeringSummary:
      existing?.notes ||
      (status === "COMPATIBLE"
        ? `${matchedDevice.model_name} (${matchedDevice.logic_level_voltage}V logic) connects directly to ${matchedComponent.component_name} over ${matchedComponent.interface_type} without a level shifter.`
        : `${matchedDevice.model_name} (${matchedDevice.logic_level_voltage}V logic) and ${matchedComponent.component_name} need extra parts (${status}).`),
  };
}

export async function PATCH(req: NextRequest) {
  const body = await req.json();
  const addition = (body.append_text || "[Bench verified with ESP32-WROOM-32 hardware].").trim();

  try {
    const before = (
      await pool.query(
        "SELECT title, content, updated_at FROM configuration_notes WHERE note_id = $1",
        [body.note_id]
      )
    ).rows[0];
    if (!before) {
      return NextResponse.json({ error: "Note not found" }, { status: 404 });
    }

    const content = before.content.includes(addition)
      ? before.content
      : `${before.content} ${addition}`;
    const { rows } = await pool.query(updateSql, [
      content,
      toVector(`${before.title} ${content}`),
      body.note_id,
      before.content,
    ]);
    if (!rows.length) {
      return NextResponse.json(
        { error: "Someone else just changed this note. Try again." },
        { status: 409 }
      );
    }
    return NextResponse.json({
      success: true,
      previousUpdatedAt: before.updated_at,
      newUpdatedAt: rows[0].updated_at,
      sql: updateSql,
      note: rows[0],
    });
  } catch (error) {
    return dbError(error);
  }
}
