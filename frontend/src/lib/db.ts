import { Pool } from "pg";

// Credentials come from DATABASE_URL, or the standard PG* variables (.env.local).
const globalForPg = globalThis as unknown as { pgPool?: Pool };

function createPool() {
  const newPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1200,
  });
  // Without a listener, losing an idle connection would crash the server.
  newPool.on("error", (error) => console.error(error));
  return newPool;
}

export const pool = (globalForPg.pgPool ??= createPool());

/** Rejected data (SQLSTATE classes 22 and 23) is the caller's mistake; the rest is ours. */
export function dbError(error: unknown) {
  const { code, message } = error as { code?: string; message: string };
  if (/^2[23]/.test(code ?? "")) {
    return Response.json({ error: message }, { status: 400 });
  }
  console.error(error);
  return Response.json(
    { error: "The database is unavailable. Nothing was saved." },
    { status: 503 }
  );
}

type Board = { logic_level_voltage: string };
type Part = { operating_voltage_min: string; operating_voltage_max: string; logic_level_voltage: string };

/** pg returns NUMERIC columns as strings, so convert before comparing. */
export function checkVoltage(board: Board, part: Part) {
  const boardV = Number(board.logic_level_voltage);
  if (boardV > Number(part.operating_voltage_max)) {
    return { ok: false, verdict: "WARNING: Overvoltage Risk - Bi-Directional Level Shifter Required" };
  }
  if (boardV < Number(part.logic_level_voltage) && boardV < Number(part.operating_voltage_min)) {
    return { ok: false, verdict: "WARNING: Undervoltage Signal Risk - Board Output May Not Trigger The Input" };
  }
  return { ok: true, verdict: "SAFE: Direct GPIO Interfacing Permitted" };
}

// ============================================================================
// 384-dimensional keyword embedding, stored and searched with pgvector.
// Hand-written concept groups plus hashed letter triples; not a trained model.
// ============================================================================

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "to", "of", "in",
  "on", "for", "with", "at", "by", "from", "up", "about", "into", "over", "after",
  "can", "how", "do", "does", "what", "which", "when", "where", "why", "and", "or",
  "if", "it", "its", "this", "that", "my", "our", "use", "using", "work", "works"
]);

// Domain semantic concept groups mapped to dedicated axes in our 384-d space
const SEMANTIC_CONCEPTS: Array<{ dims: number[]; weight: number; terms: string[] }> = [
  // Microcontroller boards
  { dims: [0, 1, 2], weight: 2.6, terms: ["esp32", "esp32-wroom-32", "wroom", "espressif", "xtensa", "gpio21", "gpio22", "gpio4"] },
  { dims: [3, 4, 5], weight: 2.6, terms: ["arduino", "uno", "rev3", "atmega328p", "avr", "5v", "d7", "a4", "a5", "nano"] },
  { dims: [6, 7, 8], weight: 2.6, terms: ["pico", "raspberry", "rp2040", "cyw43439", "micropython", "gp4", "gp5", "gp15"] },
  { dims: [9, 10], weight: 2.4, terms: ["stm32", "nucleo", "f401re", "cortex-m4"] },
  { dims: [11, 12], weight: 2.4, terms: ["esp8266", "nodemcu"] },

  // Sensors & Actuators
  { dims: [15, 16, 17], weight: 2.8, terms: ["bme280", "bosch", "pressure", "barometric", "0x76", "0x77", "sdo", "environmental"] },
  { dims: [18, 19, 20], weight: 2.8, terms: ["dht22", "am2302", "1-wire", "single-bus", "pull-up", "pullup", "4.7k", "10k", "timeout", "self-heating", "timing"] },
  { dims: [21, 22, 23], weight: 2.8, terms: ["relay", "inductive", "coil", "motor", "lamp", "optocoupler", "actuator", "high-current", "regulator"] },
  { dims: [24, 25, 26], weight: 2.8, terms: ["mpu-6050", "mpu6050", "imu", "accelerometer", "gyroscope", "motion", "6-dof", "0x68"] },
  { dims: [27, 28, 29], weight: 2.8, terms: ["ssd1306", "oled", "display", "screen", "0x3c"] },

  // Communication Buses & Protocols
  { dims: [32, 33, 34, 1, 15, 24, 27], weight: 2.2, terms: ["i2c", "sda", "scl", "wire", "bus", "address", "gpio21", "gpio22", "mpu-6050", "mpu6050", "bme280", "ssd1306"] },
  { dims: [35, 36, 37], weight: 2.2, terms: ["wi-fi", "wifi", "wlan", "mqtt", "wireless", "wpa2", "wpa3", "socket", "broker", "telemetry"] },
  { dims: [38, 39], weight: 2.0, terms: ["spi", "mosi", "miso", "sck"] },

  // Electrical / Compatibility / Wiring Concepts
  { dims: [42, 43, 44], weight: 1.8, terms: ["3.3v", "3v3", "vin", "vcc", "gnd", "ground", "wiring", "connect", "pin", "pinout", "compatible", "compatibility"] },
  { dims: [45, 46], weight: 2.0, terms: ["level", "shifter", "overvoltage", "5v", "damage", "safe", "safety"] },
];

export function normalizeQueryText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/compatable|compatibile|compatability/g, "compatible")
    .replace(/mpu6050/g, "mpu-6050")
    .replace(/bme\s*280/g, "bme280")
    .replace(/dht\s*22/g, "dht22")
    .replace(/ssd\s*1306/g, "ssd1306")
    .replace(/esp\s*32/g, "esp32")
    .replace(/pull\s*up/g, "pull-up")
    .replace(/wi\s*fi/g, "wi-fi");
}

export function computeEmbedding384(text: string): Float32Array {
  const vec = new Float32Array(384);
  const normText = normalizeQueryText(text);
  const tokens = normText
    .split(/[^a-z0-9.\-_]+/)
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));

  // 1. Activate semantic concept dimensions
  for (const concept of SEMANTIC_CONCEPTS) {
    let hits = 0;
    for (const term of concept.terms) {
      if (tokens.includes(term) || (term.length >= 4 && normText.includes(term))) {
        hits++;
      }
    }
    if (hits > 0) {
      const boost = concept.weight * (1 + Math.log1p(hits));
      for (const d of concept.dims) {
        vec[d] += boost;
      }
    }
  }

  // 2. Character 3-gram hashing into dimensions 50..383 for fine-grained lexical similarity
  const joined = tokens.join(" ");
  for (let i = 0; i <= joined.length - 3; i++) {
    const tri = joined.slice(i, i + 3);
    let h = 2166136261;
    for (let c = 0; c < 3; c++) {
      h ^= tri.charCodeAt(c);
      h = Math.imul(h, 16777619);
    }
    const dim = 50 + (Math.abs(h) % 334);
    vec[dim] += 0.65;
  }

  // 3. Small baseline background so zero-overlap queries still have valid non-zero unit norm
  for (let i = 0; i < 384; i++) {
    vec[i] += 0.008 * Math.sin((i + 1) * 0.17);
  }

  // L2 Normalize to unit vector
  let normSq = 0;
  for (let i = 0; i < 384; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < 384; i++) {
    vec[i] /= norm;
  }
  return vec;
}

/** pgvector's text form, for use as $1::vector. */
export function toVector(text: string): string {
  return JSON.stringify(Array.from(computeEmbedding384(text)));
}
