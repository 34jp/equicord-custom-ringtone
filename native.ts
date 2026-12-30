/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 34jp
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "child_process";
import { createHash } from "crypto";
import { app, IpcMainInvokeEvent } from "electron";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from "fs/promises";
import { homedir } from "os";
import { basename, delimiter, join } from "path";

const YOUTUBE = /^((www|m|music)\.)?youtube\.com$|^youtu\.be$/;

function run(cmd: string, args: string[]) {
    const PATH = [join(homedir(), ".local", "bin"), process.env.PATH].join(delimiter);
    return new Promise<void>((resolve, reject) => {
        execFile(cmd, args, { env: { ...process.env, PATH }, timeout: 600_000, maxBuffer: 16 * 1024 * 1024 },
            (err, _out, stderr) => err ? reject(new Error(stderr.trim().split("\n").pop() || err.message)) : resolve());
    });
}

const trim = (input: string, output: string, start: number, length: number) =>
    run("ffmpeg", ["-v", "error", "-y", "-ss", String(start), "-t", String(length), "-i", input, "-vn", "-c:a", "libopus", "-b:a", "128k", output]);

export async function loadTracks(_: IpcMainInvokeEvent, source: string, start: number, length: number, max: number): Promise<{ tracks: Uint8Array[]; } | { error: string; }> {
    let tmp: string | undefined;
    try {
        source = source.trim().replace(/^["']|["']$/g, "");
        start = Math.max(0, Number(start) || 0);
        length = Math.min(7200, Math.max(3, Number(length) || 30));
        max = Math.min(25, Math.max(1, Math.floor(Number(max) || 10)));

        const isUrl = /^https?:\/\//i.test(source);
        if (isUrl && !YOUTUBE.test(new URL(source).hostname)) return { error: "Only YouTube links or local files are supported." };
        if (!isUrl) source = source.replace(/^file:\/\//, "").replace(/^~(?=\/)/, homedir());

        const stamp = isUrl ? "" : String((await stat(source)).mtimeMs);
        const root = join(app.getPath("userData"), "customRingtone");
        const dir = join(root, createHash("sha1").update([source, stamp, start, length, max].join("|")).digest("hex"));
        let files = await readdir(dir).catch(() => [] as string[]);

        if (!files.length) {
            await mkdir(root, { recursive: true });
            tmp = await mkdtemp(join(root, "tmp-"));
            const out = join(tmp, "out");
            await mkdir(out);

            let inputs = [source];
            if (isUrl) {
                const dl = join(tmp, "dl");
                // a broken playlist entry makes yt-dlp fail, keep whatever it did download
                const failed = await run("yt-dlp", ["--ignore-config", "--no-playlist", "--playlist-end", String(max), "-f", "bestaudio/best", "-o", join(dl, "%(autonumber)s-%(id)s.%(ext)s"), "--", source])
                    .then(() => null, (e: Error) => e);
                inputs = (await readdir(dl).catch(() => [] as string[])).filter(f => !f.endsWith(".part")).map(f => join(dl, f));
                if (!inputs.length) throw failed ?? new Error("yt-dlp downloaded nothing.");
            }

            for (const input of inputs) await trim(input, join(out, basename(input) + ".ogg"), start, length);
            await rm(dir, { recursive: true, force: true });
            await rename(out, dir);
            files = await readdir(dir);
        }

        return { tracks: await Promise.all(files.sort().map(f => readFile(join(dir, f)))) };
    } catch (e: any) {
        return { error: String(e?.message ?? e) };
    } finally {
        if (tmp) await rm(tmp, { recursive: true, force: true });
    }
}
