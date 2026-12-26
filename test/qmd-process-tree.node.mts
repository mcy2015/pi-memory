/**
 * Process-tree cleanup under Node, the runtime pi actually uses.
 *
 * The unit suite runs on Bun, which diverges from Node right where this
 * matters: Bun's execFile honors `detached` and its process.kill rejects
 * negative pids, Node's execFile drops `detached` and its process.kill takes
 * them. Run this with Node after touching execFileQmd / signalProcessGroup:
 *
 *   npx tsx test/qmd-process-tree.node.mts
 *
 * Exits non-zero when a worker of a fake qmd launcher survives cleanup.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { _setQmdKillGraceMsForTest, runQmdSearch } from "../index.js";

/** A stand-in for @tobilu/qmd's bin/qmd launcher: starts a worker, then waits for it. */
function writeLauncher(dir: string, ignoreTerm: boolean): string {
	const bin = path.join(dir, "bin");
	fs.mkdirSync(bin, { recursive: true });
	const pidFile = path.join(dir, "worker.pid");
	fs.writeFileSync(
		path.join(bin, "qmd"),
		["#!/bin/sh", ignoreTerm ? "trap '' TERM" : "", "/bin/sleep 60 &", `echo $! > "${pidFile}"`, "wait"].join("\n"),
		{ mode: 0o755 },
	);
	return pidFile;
}

function workerPid(pidFile: string): number {
	try {
		return Number(fs.readFileSync(pidFile, "utf-8").trim());
	} catch {
		return 0;
	}
}

function isAlive(pid: number): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function workerDies(ignoreTerm: boolean): Promise<boolean> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-memory-qmd-node-"));
	const pidFile = writeLauncher(dir, ignoreTerm);
	const previousPath = process.env.PATH;
	process.env.PATH = `${path.join(dir, "bin")}:${previousPath ?? ""}`;
	_setQmdKillGraceMsForTest(300);
	try {
		await runQmdSearch("keyword", "x", 1, 500).then(
			() => {
				throw new Error("expected the timed-out call to reject");
			},
			() => undefined,
		);
		const worker = workerPid(pidFile);
		const deadline = Date.now() + 3_000;
		while (Date.now() < deadline && isAlive(worker)) {
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		const survived = isAlive(worker);
		if (survived) {
			try {
				process.kill(worker, "SIGKILL");
			} catch {
				// already gone
			}
		}
		return !survived;
	} finally {
		process.env.PATH = previousPath;
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

const sigterm = await workerDies(false);
console.log(`worker dies with the launcher on SIGTERM: ${sigterm ? "ok" : "FAILED"}`);
const sigkill = await workerDies(true);
console.log(`worker ignoring SIGTERM dies on SIGKILL: ${sigkill ? "ok" : "FAILED"}`);
console.log(`runtime: node ${process.version}`);
process.exit(sigterm && sigkill ? 0 : 1);
