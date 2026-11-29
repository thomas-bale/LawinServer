import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, open, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { values } = parseArgs({ options: {
    launcher: { type: "string" }, cosmetics: { type: "string" },
    state: { type: "string" }, "no-open": { type: "boolean" }
} });
const state = resolve(values.state ?? join(homedir(), "Library", "Application Support", "Lawin Local Reboot"));
const runtime = join(state, "backend");
const settingsFile = join(state, "settings.json");
const cosmeticIndex = join(state, "cosmetic-seasons.json");

async function readOptional(file) {
    try { return await readFile(file, "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function start() {
    const saved = JSON.parse(await readOptional(settingsFile) ?? "{}");
    let launcher = values.launcher ?? saved.launcher;
    let mode = values.cosmetics ?? saved.cosmetics;
    if (process.stdin.isTTY && ((!launcher && !values["no-open"]) || !mode)) {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        try {
            launcher ??= values["no-open"] ? undefined : (await input.question("Path to the installed Reboot .app: ")).trim();
            mode ??= (await input.question("Cosmetics (all or current) [all]: ")).trim() || "all";
        } finally { input.close(); }
    }
    mode ??= "all";
    if (!["all", "current"].includes(mode)) throw new Error("Choose all or current for cosmetics");
    if (!values["no-open"] && (!launcher || !await readOptional(join(launcher, "Contents", "Info.plist")))) {
        throw new Error("Supply the path to an installed Reboot .app with --launcher");
    }

    const instance = saved.instance ?? randomUUID();
    async function health() {
        let response;
        try { response = await fetch("http://127.0.0.1:3551/local/health", { signal: AbortSignal.timeout(800) }); }
        catch { return null; }
        if (response.ok) {
            const status = await response.json().catch(() => null);
            if (status?.service === "lawin-local" && status.instance === instance) return status;
        }
        throw new Error("Port 3551 is already in use by another backend");
    }

    let running = await health();
    if (!running?.ready || running.cosmetics !== mode) {
        if (mode === "current" && !await readOptional(cosmeticIndex)) {
            const response = await fetch("https://fortnite-api.com/v2/cosmetics/br", { signal: AbortSignal.timeout(45_000) });
            if (!response.ok) throw new Error(`Cosmetic metadata request failed (HTTP ${response.status})`);
            const payload = await response.json();
            const index = {};
            for (const cosmetic of payload.data) {
                const season = Number(cosmetic.introduction?.backendValue);
                const type = cosmetic.type?.backendValue;
                if (type && cosmetic.id && Number.isSafeInteger(season) && season > 0) {
                    index[`${type}:${cosmetic.id}`.toLowerCase()] = season;
                }
            }
            if (!Object.keys(index).length) throw new Error("The cosmetic catalog has no season metadata");
            await writeFile(cosmeticIndex, JSON.stringify(index));
        }

        await mkdir(runtime, { recursive: true });
        for (const entry of ["Config", "profiles"]) {
            await cp(join(root, entry), join(runtime, entry), { recursive: true, force: false });
        }
        for (const entry of ["structure", "responses", "public", "CloudStorage", "index.js", "package.json", "package-lock.json"]) {
            await cp(join(root, entry), join(runtime, entry), { recursive: true });
        }
        const dependencies = createHash("sha256").update(await readFile(join(runtime, "package-lock.json"))).digest("hex");
        const dependencyStamp = join(runtime, ".dependencies");
        if (await readOptional(dependencyStamp) !== dependencies) {
            const install = spawnSync("npm", ["ci", "--ignore-scripts", "--no-fund", "--no-audit"], { cwd: runtime, stdio: "inherit" });
            if (install.status !== 0) throw install.error ?? new Error("Could not install backend dependencies");
            await writeFile(dependencyStamp, dependencies);
        }

        if (running) {
            process.kill(running.pid, "SIGTERM");
            for (let i = 0; i < 20 && await health(); i++) await delay(100);
            running = await health();
            if (running) throw new Error("The existing backend did not stop");
        }
        await writeFile(settingsFile, JSON.stringify({ launcher, cosmetics: mode, instance }, null, 2));
        const localData = join(state, "data");
        await mkdir(localData, { recursive: true });
        const logPath = join(state, "backend.log");
        const log = await open(logPath, "a");
        const child = spawn(process.execPath, ["index.js"], {
            cwd: runtime, detached: true, stdio: ["ignore", log.fd, log.fd],
            env: { ...process.env, PORT: "3551", LAWIN_XMPP_PORT: "80", LOCALAPPDATA: localData,
                LAWIN_LOCAL_ONLY: "1", LAWIN_INSTANCE: instance, LAWIN_SKIP_STARTUP_NEWS: "1",
                LAWIN_LOCKER_MODE: mode, LAWIN_COSMETIC_INDEX: cosmeticIndex }
        });
        await log.close();
        child.unref();
        for (let i = 0; i < 40; i++) {
            running = await health();
            if (running?.ready) break;
            await delay(150);
        }
        if (!running?.ready) {
            child.kill();
            throw new Error(`The backend did not become ready. See ${logPath}`);
        }
    }

    console.log(`Local backend ready on port 3551. Cosmetics: ${mode}.`);
    if (!values["no-open"]) {
        await writeFile(settingsFile, JSON.stringify({ launcher, cosmetics: mode, instance }, null, 2));
        const launch = spawnSync("/usr/bin/open", ["-a", launcher], { stdio: "inherit" });
        if (launch.status !== 0) throw launch.error ?? new Error("Reboot could not be opened");
    }
}

async function runSetup() {
    if (process.platform !== "darwin") throw new Error("This setup is for macOS");
    await mkdir(state, { recursive: true });
    const lock = join(state, "setup.lock");
    const result = spawnSync("/usr/bin/shlock", ["-f", lock, "-p", String(process.pid)]);
    if (result.status !== 0) throw result.error ?? new Error("A setup is already running for this folder");
    try { await start(); }
    finally { await unlink(lock); }
}

runSetup().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
