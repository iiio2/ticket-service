import process from "node:process";
import axios from "axios";
import { Pool } from "pg";

const BASE_URL = "http://localhost:3000";
const EVENT_ID = "EVENT_TEST";
const TOTAL_TICKETS = 32;
const QUANTITY_PER_REQUEST = 8;
const CONCURRENT_REQUESTS = 10;

const pg = new Pool({
  host: "localhost",
  port: 5433,
  database: "tickets",
  user: "postgres",
  password: "postgres",
});

async function main() {
  console.log("=== Ticket Service Bug Reproduction ===\n");

  // 1. Reset database to known state
  await pg.query("TRUNCATE TABLE issued_tickets CASCADE");
  await pg.query("DELETE FROM ticket_pools");
  await pg.query(
    "INSERT INTO ticket_pools (event_id, total, available) VALUES ($1, $2, $2)",
    [EVENT_ID, TOTAL_TICKETS],
  );
  console.log(
    `Setup: event=${EVENT_ID}, total=${TOTAL_TICKETS}, available=${TOTAL_TICKETS}`,
  );
  console.log(
    `Firing ${CONCURRENT_REQUESTS} concurrent requests for ${QUANTITY_PER_REQUEST} tickets each...\n`,
  );

  // 2. Fire concurrent requests
  const requests = Array.from({ length: CONCURRENT_REQUESTS }, (_, i) =>
    axios
      .post(`${BASE_URL}/purchase`, {
        userId: `user_${i}`,
        eventId: EVENT_ID,
        quantity: QUANTITY_PER_REQUEST,
      })
      .then((r) => ({
        success: true,
        user: `user_${i}`,
        tickets: r.data.tickets as number[],
      }))
      .catch((e) => ({
        success: false,
        user: `user_${i}`,
        error: e.response?.data?.error || e.message,
      })),
  );

  const results = await Promise.all(requests);

  // 3. Report results
  const successes = results.filter((r) => r.success);
  const failures = results.filter((r) => !r.success);
  const expectedSuccesses = TOTAL_TICKETS / QUANTITY_PER_REQUEST; // 4

  console.log(`Results: ${successes.length} succeeded, ${failures.length} failed`);
  console.log(`Expected: ${expectedSuccesses} successes, ${CONCURRENT_REQUESTS - expectedSuccesses} failures\n`);

  // 4. Check overselling
  const poolResult = await pg.query(
    "SELECT available FROM ticket_pools WHERE event_id = $1",
    [EVENT_ID],
  );
  const available = poolResult.rows[0]?.available;
  console.log(`--- BUG 1: Overselling ---`);
  console.log(`available column: ${available} (expected: 0)`);
  if (available < 0) {
    console.log(`BUG CONFIRMED: available is negative (${available}), tickets were oversold!`);
  } else if (successes.length > expectedSuccesses) {
    console.log(`BUG CONFIRMED: ${successes.length} purchases succeeded, only ${expectedSuccesses} should have!`);
  } else {
    console.log(`No overselling detected.`);
  }

  // 5. Check duplicate ticket numbers
  const dupes = await pg.query(
    `SELECT ticket_number, COUNT(*)::int as count
     FROM issued_tickets WHERE event_id = $1
     GROUP BY ticket_number HAVING COUNT(*) > 1
     ORDER BY ticket_number`,
    [EVENT_ID],
  );
  console.log(`\n--- BUG 2: Duplicate Ticket Numbers ---`);
  if (dupes.rowCount && dupes.rowCount > 0) {
    console.log(`BUG CONFIRMED: ${dupes.rowCount} ticket numbers assigned to multiple users!`);
    console.table(dupes.rows);
  } else {
    console.log(`No duplicate ticket numbers detected.`);
  }

  // 6. Summary
  const totalIssued = await pg.query(
    "SELECT COUNT(*)::int as count FROM issued_tickets WHERE event_id = $1",
    [EVENT_ID],
  );
  console.log(`\n--- Summary ---`);
  console.log(`Total tickets issued: ${totalIssued.rows[0]?.count} (expected: ${TOTAL_TICKETS})`);
  console.log(`Successful purchases: ${successes.length} (expected: ${expectedSuccesses})`);

  await pg.end();
}

main().catch((e) => {
  console.error(e);
  pg.end();
  process.exit(1);
});
