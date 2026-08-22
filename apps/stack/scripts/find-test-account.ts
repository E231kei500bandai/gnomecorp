/**
 * Read-only: find a wallet to run the $0.01 firm-payout live test FROM. Looks up
 * the operator account (by the known GnomeWhisperer MC uuid) + a count of funded
 * wallets. No writes. CHECK_DB_URL must point at the prod DB (public proxy).
 */
import { Client } from "pg";

const OPERATOR_UUID = "36e2ae86-39a7-4bcc-859d-7c8bbde298e0"; // GnomeWhisperer

async function main() {
  const c = new Client({ connectionString: process.env.CHECK_DB_URL });
  await c.connect();
  try {
    const op = await c.query(
      `SELECT u.id AS "userId", u.name, ml."playerName", la.balance
         FROM "User" u
         LEFT JOIN "MinecraftLink" ml ON ml."userId" = u.id AND ml.uuid = $1
         LEFT JOIN "LedgerAccount" la ON la."userId" = u.id
        WHERE ml.uuid = $1`,
      [OPERATOR_UUID],
    );
    console.log("operator (GnomeWhisperer):", op.rows.length ? JSON.stringify(op.rows[0]) : "(not linked here)");

    const funded = await c.query(
      `SELECT count(*)::int AS n, COALESCE(max(balance), 0)::text AS maxbal
         FROM "LedgerAccount" WHERE "userId" IS NOT NULL AND balance > 0`,
    );
    console.log("funded user wallets:", JSON.stringify(funded.rows[0]));

    // Top funded wallet (id + balance only, no PII) as a fallback test source.
    const top = await c.query(
      `SELECT "userId", balance::text FROM "LedgerAccount"
         WHERE "userId" IS NOT NULL AND balance > 0 ORDER BY balance DESC LIMIT 1`,
    );
    console.log("top funded wallet:", top.rows.length ? JSON.stringify(top.rows[0]) : "(none)");
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
