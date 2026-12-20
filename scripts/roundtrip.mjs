// ER round-trip gate: initialize (base) -> delegate (base) -> flip+tick (ER)
// -> settle commit+undelegate (ER) -> verify base-layer state.
// Devnet only. Wallet: .devnet-wallet.json (throwaway, airdrop-funded).
import {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
  SystemProgram, sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import { createHash } from "crypto";
import { readFileSync, writeFileSync, existsSync } from "fs";

const PROGRAM_ID = new PublicKey("9Vdmi2AdgdozzpB8PCVdktLMjvTmGHPdGBt9ogAxRnuV");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const VALIDATOR_AS = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const BASE_RPC = "https://api.devnet.solana.com";
const ER_RPC = "https://devnet-as.magicblock.app";

const disc = (name) =>
  createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i8 = (v) => Buffer.from([v & 0xff]);

function loadWallet() {
  const path = new URL("../.devnet-wallet.json", import.meta.url).pathname;
  if (existsSync(path))
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path))));
  const kp = Keypair.generate();
  writeFileSync(path, JSON.stringify([...kp.secretKey]));
  return kp;
}

export function pdas(wallet) {
  const [round] = PublicKey.findProgramAddressSync(
    [Buffer.from("round"), wallet.toBuffer()], PROGRAM_ID);
  const [buffer] = PublicKey.findProgramAddressSync(
    [Buffer.from("buffer"), round.toBuffer()], PROGRAM_ID);
  const [record] = PublicKey.findProgramAddressSync(
    [Buffer.from("delegation"), round.toBuffer()], DELEGATION_PROGRAM);
  const [metadata] = PublicKey.findProgramAddressSync(
    [Buffer.from("delegation-metadata"), round.toBuffer()], DELEGATION_PROGRAM);
  return { round, buffer, record, metadata };
}

const ix = (name, keys, data = Buffer.alloc(0)) =>
  new TransactionInstruction({
    programId: PROGRAM_ID, keys,
    data: Buffer.concat([disc(name), data]),
  });
const meta = (pubkey, isSigner = false, isWritable = false) =>
  ({ pubkey, isSigner, isWritable });

export function decodeRound(data) {
  let o = 8 + 32;
  const price = Number(data.readBigInt64LE(o)); o += 8;
  const tick = Number(data.readBigUInt64LE(o)); o += 8;
  const player = Number(data.readBigInt64LE(o)); o += 8;
  const bot = Number(data.readBigInt64LE(o)); o += 8;
  const seed = Number(data.readBigUInt64LE(o)); o += 8;
  return { price, tick, player, bot, seed,
    playerPos: data.readInt8(o), botPos: data.readInt8(o + 1),
    state: data[o + 2] };
}

async function send(conn, wallet, instruction, label) {
  // Poll-based confirmation (websocket subscriptions may not survive proxies).
  const tx = new Transaction().add(instruction);
  tx.feePayer = wallet.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(wallet);
  const sig = await conn.sendRawTransaction(tx.serialize(),
    { skipPreflight: false });
  for (let i = 0; i < 60; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error(`${label} failed: ${JSON.stringify(st.err)} ${sig}`);
    if (st && (st.confirmationStatus === "confirmed" ||
               st.confirmationStatus === "finalized")) {
      console.log(`${label}: ${sig}`);
      return sig;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label} not confirmed in 60s: ${sig}`);
}

async function main() {
  const wallet = loadWallet();
  const base = new Connection(BASE_RPC, "confirmed");
  const er = new Connection(ER_RPC, "confirmed");
  const { round, buffer, record, metadata } = pdas(wallet.publicKey);
  console.log("wallet", wallet.publicKey.toBase58());
  console.log("round PDA", round.toBase58());

  let bal = await base.getBalance(wallet.publicKey);
  console.log("balance SOL", bal / LAMPORTS_PER_SOL);
  if (bal < 0.05 * LAMPORTS_PER_SOL) {
    console.log("airdropping 1 SOL devnet...");
    const sig = await base.requestAirdrop(wallet.publicKey, LAMPORTS_PER_SOL);
    await base.confirmTransaction(sig, "confirmed");
    bal = await base.getBalance(wallet.publicKey);
    console.log("balance SOL", bal / LAMPORTS_PER_SOL);
  }

  const seed = Math.floor(Math.random() * 1e9);
  await send(base, wallet, ix("initialize", [
    meta(round, false, true), meta(wallet.publicKey, true, true),
    meta(SystemProgram.programId),
  ], u64(seed)), "initialize");

  await send(base, wallet, ix("delegate", [
    meta(wallet.publicKey, true), meta(buffer, false, true),
    meta(record, false, true), meta(metadata, false, true),
    meta(round, false, true), meta(PROGRAM_ID),
    meta(DELEGATION_PROGRAM), meta(SystemProgram.programId),
    meta(VALIDATOR_AS),
  ]), "delegate");

  const info = await base.getAccountInfo(round);
  console.log("owner after delegate", info.owner.toBase58());

  await send(er, wallet, ix("flip", [
    meta(round, false, true), meta(wallet.publicKey, true),
  ], i8(1)), "flip LONG (ER)");

  let price = 10000;
  for (let t = 1; t <= 5; t++) {
    const delta = Math.round(Math.sin(seed + t) * 40);
    price += delta;
    await send(er, wallet, ix("tick", [
      meta(round, false, true), meta(wallet.publicKey, true),
    ], Buffer.concat([i64(delta), i8(-1)])), `tick ${t} delta ${delta} (ER)`);
  }
  const erInfo = await er.getAccountInfo(round);
  console.log("ER state", decodeRound(erInfo.data));

  await send(er, wallet, ix("settle", [
    meta(wallet.publicKey, true, true), meta(round, false, true),
    meta(MAGIC_PROGRAM), meta(MAGIC_CONTEXT, false, true),
  ]), "settle commit+undelegate (ER)");

  for (let i = 0; i < 30; i++) {
    const b = await base.getAccountInfo(round);
    if (b && b.owner.equals(PROGRAM_ID)) {
      console.log("owner restored to program after", i, "checks");
      console.log("BASE state", decodeRound(b.data));
      console.log("ROUND-TRIP PASS");
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log("FAIL: owner not restored in 60s");
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
