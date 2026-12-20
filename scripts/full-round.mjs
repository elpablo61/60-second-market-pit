// Full 60-tick round on devnet ER, mirroring the frontend game loop.
import { Connection, Keypair, PublicKey, Transaction,
  TransactionInstruction, SystemProgram } from "@solana/web3.js";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { pdas, decodeRound } from "./roundtrip.mjs";

const PROGRAM_ID = new PublicKey("9Vdmi2AdgdozzpB8PCVdktLMjvTmGHPdGBt9ogAxRnuV");
const DELEGATION = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const MAGIC = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CTX = new PublicKey("MagicContext1111111111111111111111111111111");
const VALIDATOR = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const base = new Connection("https://api.devnet.solana.com", "confirmed");
const er = new Connection("https://devnet-as.magicblock.app", "confirmed");
const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
  readFileSync(new URL("../.devnet-wallet.json", import.meta.url)))));
const { round, buffer, record, metadata } = pdas(wallet.publicKey);
const disc = (n) => createHash("sha256").update(`global:${n}`).digest().subarray(0, 8);
const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const meta = (pubkey, s = false, w = false) => ({ pubkey, isSigner: s, isWritable: w });
const ix = (name, keys, data = Buffer.alloc(0)) => new TransactionInstruction({
  programId: PROGRAM_ID, keys, data: Buffer.concat([disc(name), data]) });

async function send(conn, instruction, label, wait = true) {
  const tx = new Transaction().add(instruction);
  tx.feePayer = wallet.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(wallet);
  const sig = await conn.sendRawTransaction(tx.serialize());
  console.log(label, sig);
  if (!wait) return sig;
  for (let i = 0; i < 90; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error(`${label} ${JSON.stringify(st.err)} ${sig}`);
    if (st && ["confirmed", "finalized"].includes(st.confirmationStatus)) return sig;
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error(label + " timeout " + sig);
}

const seed = Math.floor(Math.random() * 1e9);
console.log("seed", seed, "balance", await base.getBalance(wallet.publicKey) / 1e9);
await send(base, ix("initialize",
  [meta(round, false, true), meta(wallet.publicKey, true, true),
   meta(SystemProgram.programId)], u64(seed)), "initialize");
await send(base, ix("delegate",
  [meta(wallet.publicKey, true), meta(buffer, false, true),
   meta(record, false, true), meta(metadata, false, true),
   meta(round, false, true), meta(PROGRAM_ID), meta(DELEGATION),
   meta(SystemProgram.programId), meta(VALIDATOR)]), "delegate");

let pos = 1, botPos = 0, price = 10000, pScore = 0, bScore = 0;
await send(er, ix("flip", [meta(round, false, true), meta(wallet.publicKey, true)],
  Buffer.from([1])), "flip LONG", false);
const t0 = Date.now();
for (let tick = 0; tick < 60; tick++) {
  const delta = Math.round(Math.sin(seed + tick * 1.7) * 35
    + Math.cos(seed / 7 + tick * 0.6) * 25);
  if (tick % 7 === 0) botPos = delta >= 0 ? 1 : -1;
  if (tick === 20 || tick === 40) {
    pos = tick === 20 ? -1 : 1;
    await send(er, ix("flip", [meta(round, false, true),
      meta(wallet.publicKey, true)], Buffer.from([pos & 0xff])),
      `flip ${pos}`, false);
  }
  await send(er, ix("tick", [meta(round, false, true), meta(wallet.publicKey, true)],
    Buffer.concat([i64(delta), Buffer.from([botPos & 0xff])])),
    `tick ${tick + 1} delta ${delta}`, false);
  price += delta; pScore += pos * delta; bScore += botPos * delta;
  const wait = t0 + (tick + 1) * 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
console.log("loop seconds", (Date.now() - t0) / 1000,
  "expected", { price, pScore, bScore });
await new Promise((r) => setTimeout(r, 3000));
console.log("ER state", decodeRound((await er.getAccountInfo(round)).data));
await send(er, ix("settle",
  [meta(wallet.publicKey, true, true), meta(round, false, true),
   meta(MAGIC), meta(MAGIC_CTX, false, true)]), "settle");
for (let i = 0; i < 30; i++) {
  const b = await base.getAccountInfo(round);
  if (b?.owner.equals(PROGRAM_ID)) {
    console.log("BASE state", decodeRound(b.data));
    console.log("FULL ROUND PASS");
    break;
  }
  await new Promise((r) => setTimeout(r, 2000));
}
console.log("balance after", await base.getBalance(wallet.publicKey) / 1e9);
