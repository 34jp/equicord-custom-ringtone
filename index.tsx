/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 34jp
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addAudioProcessor, AudioPlayerInterface, playAudio, removeAudioProcessor } from "@api/AudioPlayer";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { showToast } from "@webpack/common";

const Native = VencordNative.pluginHelpers.CustomRingtone as PluginNative<typeof import("./native")>;

// setting key -> Discord sound name
const RINGTONES = {
    gettingCalled: "call_ringing",
    gettingCalledChristmas: "winter_call_ringing",
    gettingCalledHalloween: "halloween_call_ringing",
    gettingCalledSnowsgiving: "call_ringing_snowsgiving",
    gettingCalledSnowHalation: "call_ringing_snow_halation",
    gettingCalledSecretBeat: "call_ringing_beat",
    callingSomeone: "call_calling",
    callingSomeoneChristmas: "winter_call_calling",
    callingSomeoneHalloween: "halloween_call_calling"
} as const;

type Key = keyof typeof RINGTONES;
const KEYS = Object.keys(RINGTONES) as Key[];

// source -> blob URLs
let loaded = new Map<string, string[]>();
const picks = new Map<string, { index: number; time: number; }>();
let loadId = 0;
let timer: ReturnType<typeof setTimeout>;
let preview: AudioPlayerInterface | undefined;

const sourceFor = (key: Key) => (settings.store.replaceAllRingtones ? settings.store.source : settings.store[key]).trim();

function revoke(map: Map<string, string[]>) {
    map.forEach(urls => urls.forEach(url => URL.revokeObjectURL(url)));
}

function clear() {
    revoke(loaded);
    loaded = new Map();
    picks.clear();
}

async function load() {
    const id = ++loadId;
    const { start, length, maxTracks } = settings.store;
    const next = new Map<string, string[]>();

    for (const source of new Set(KEYS.map(sourceFor).filter(Boolean))) {
        const result = await Native.loadTracks(source, start, length, maxTracks);
        if (id !== loadId) return revoke(next);
        if ("error" in result) showToast({ text: `CustomRingtone: ${result.error}`, variant: "critical" });
        else next.set(source, result.tracks.map(data => URL.createObjectURL(new Blob([data as BlobPart], { type: "audio/ogg" }))));
    }

    stopPreview();
    clear();
    loaded = next;
    const count = [...next.values()].reduce((sum, urls) => sum + urls.length, 0);
    if (count) showToast({ text: `CustomRingtone: ${count} track(s) ready` });
}

function reload() {
    clearTimeout(timer);
    timer = setTimeout(load, 1500);
}

function stopPreview() {
    preview?.stop();
    preview = undefined;
}

function play(key: Key) {
    stopPreview();
    preview = playAudio(RINGTONES[key]);
}

const label = (key: Key) => key.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase());

const bar = (description: string) => ({
    type: OptionType.STRING as const,
    description,
    default: "",
    hidden: () => settings.store.replaceAllRingtones,
    onChange: reload
});

const settings = definePluginSettings({
    replaceAllRingtones: {
        type: OptionType.BOOLEAN,
        description: "Use one ringtone for everything. Turn off to set each one separately",
        default: true,
        onChange: reload
    },
    source: {
        type: OptionType.STRING,
        description: "YouTube video link, YouTube playlist link, or path to a local file",
        default: "https://youtu.be/ULu_FW-YNhw",
        hidden: () => !settings.store.replaceAllRingtones,
        onChange: reload
    },
    gettingCalled: bar("Link or file, empty = Discord default"),
    gettingCalledChristmas: bar("Link or file, empty = Discord default"),
    gettingCalledHalloween: bar("Link or file, empty = Discord default"),
    gettingCalledSnowsgiving: bar("Link or file, empty = Discord default"),
    gettingCalledSnowHalation: bar("Link or file, empty = Discord default"),
    gettingCalledSecretBeat: bar("Link or file, empty = Discord default"),
    callingSomeone: bar("Link or file, empty = Discord default"),
    callingSomeoneChristmas: bar("Link or file, empty = Discord default"),
    callingSomeoneHalloween: bar("Link or file, empty = Discord default"),
    start: {
        type: OptionType.NUMBER,
        description: "Start at this second",
        default: 0,
        onChange: reload
    },
    length: {
        type: OptionType.NUMBER,
        description: "Length in seconds before it loops (3-7200, long values take longer to load)",
        default: 30,
        onChange: reload
    },
    maxTracks: {
        type: OptionType.NUMBER,
        description: "Playlists: how many videos to load (1-25), one random track per call",
        default: 10,
        onChange: reload
    },
    volume: {
        type: OptionType.SLIDER,
        description: "Ringtone volume",
        markers: [0, 25, 50, 75, 100],
        default: 50,
        stickToMarkers: false
    },
    controls: {
        type: OptionType.COMPONENT,
        component: () => {
            const { replaceAllRingtones } = settings.use(["replaceAllRingtones"]);
            const keys = replaceAllRingtones ? [] : KEYS.filter(sourceFor);

            return (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {replaceAllRingtones && <Button onClick={() => play("gettingCalled")}>Preview</Button>}
                    {keys.map(key => <Button key={key} onClick={() => play(key)}>Preview {label(key)}</Button>)}
                    <Button onClick={stopPreview}>Stop</Button>
                    <Button onClick={load}>Reload</Button>
                </div>
            );
        }
    }
});

export default definePlugin({
    name: "CustomRingtone",
    description: "Replaces the call ringtones with a YouTube video, playlist or local file",
    authors: [{ name: "34.jp", id: 1009556762334072933n }],
    dependencies: ["AudioPlayerAPI"],
    settings,

    // Discord creates its ringtone players once at startup, so reprocess them every time they play
    patches: [{
        find: "could not play audio",
        replacement: {
            match: /(?:loop|play)\(\)\{(?=this\.ensureAudio\(\))/g,
            replace: "$&this.processAudio?.();"
        }
    }],

    start() {
        addAudioProcessor("CustomRingtone", data => {
            const key = KEYS.find(k => RINGTONES[k] === data.audio);
            const urls = key && loaded.get(sourceFor(key));
            if (!urls?.length) return;

            // new call (not just a reprocess of the running one): pick another track
            const last = picks.get(data.audio);
            let index = last?.index ?? Math.floor(Math.random() * urls.length);
            if (last && Date.now() - last.time > 30_000 && urls.length > 1)
                index += 1 + Math.floor(Math.random() * (urls.length - 1));
            index %= urls.length;
            picks.set(data.audio, { index, time: Date.now() });

            data.audio = urls[index];
            data.volume = settings.store.volume;
        });
        load();
    },

    stop() {
        removeAudioProcessor("CustomRingtone");
        clearTimeout(timer);
        loadId++;
        stopPreview();
        clear();
    }
});
