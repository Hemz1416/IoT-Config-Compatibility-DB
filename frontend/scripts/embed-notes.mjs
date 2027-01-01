// Gives every note the same kind of vector the search uses. Run after seeding.
import { pool, toVector } from "../src/lib/db.ts";

const { rows } = await pool.query("SELECT note_id, title, content FROM configuration_notes");
for (const note of rows) {
  await pool.query("UPDATE configuration_notes SET embedding = $1::vector WHERE note_id = $2", [
    toVector(`${note.title} ${note.content}`),
    note.note_id,
  ]);
}
await pool.end();
console.log(`Embedded ${rows.length} notes`);
