// Needs the seeded database and the app running on port 3000. Removes what it adds.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { pool } from "../src/lib/db.ts";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const NAME = "API-TEST-BOARD";

async function call(path, method = "GET", body) {
  const response = await fetch(BASE + path, { method, body: body && JSON.stringify(body) });
  return { status: response.status, ...(await response.json()) };
}
const board = { model_name: NAME, operating_voltage: "3.3", logic_level_voltage: "3.3" };

after(async () => {
  await pool.query("DELETE FROM devices WHERE model_name = $1", [NAME]);
  await pool.end();
});

test("a device and its compatibility result are really saved, then deleted", async () => {
  const { device } = await call("/api/devices", "POST", board);
  const saved = await pool.query("SELECT model_name FROM devices WHERE device_id = $1", [device.device_id]);
  assert.equal(saved.rows[0].model_name, NAME);

  const { entry } = await call("/api/compatibility", "POST", { device_id: device.device_id, component_id: 5 });
  const result = await pool.query("SELECT * FROM compatibility WHERE compatibility_id = $1", [entry.compatibility_id]);
  assert.equal(result.rows[0].compatibility_status, "REQUIRES_LEVEL_SHIFTER");

  assert.equal((await call("/api/devices", "POST", board)).status, 400, "duplicate name");
  assert.equal((await call("/api/devices", "POST", { action: "delete", device_id: device.device_id })).status, 200);
  const left = await pool.query("SELECT 1 FROM devices WHERE model_name = $1", [NAME]);
  assert.equal(left.rowCount, 0);
});

test("the database rejects impossible voltages", async () => {
  const { status, error } = await call("/api/devices", "POST", { ...board, operating_voltage: "99" });
  assert.equal(status, 400);
  assert.match(error, /chk_devices_operating_voltage|overflow/);
});

test("typed search ranks the matching note first", async () => {
  const expected = {
    "How to wire BME280 I2C sensor to ESP32 3.3V pins": 1,
    "DHT22 pull-up resistor timeout on ESP32 GPIO4": 2,
    "Driving 5V relay module safely with Arduino Uno": 3,
    "Raspberry Pi Pico W Wi-Fi and MQTT client setup": 4,
  };
  for (const [question, noteId] of Object.entries(expected)) {
    const { notes } = await call(`/api/notes?q=${encodeURIComponent(question)}`);
    assert.equal(notes[0].note_id, noteId, question);
  }
});

test("adding to a note keeps edits made directly in the database", async () => {
  const { rows } = await pool.query("SELECT content, embedding FROM configuration_notes WHERE note_id = 2");
  try {
    await pool.query("UPDATE configuration_notes SET content = 'Edited in SQL.' WHERE note_id = 2");
    const { note, previousUpdatedAt, newUpdatedAt } = await call("/api/notes", "PATCH", { note_id: 2, append_text: "From the app." });
    assert.equal(note.content, "Edited in SQL. From the app.");
    assert.ok(newUpdatedAt > previousUpdatedAt, "the trigger updates the time");
  } finally {
    await pool.query("UPDATE configuration_notes SET content = $1, embedding = $2 WHERE note_id = 2", [rows[0].content, rows[0].embedding]);
  }
});
