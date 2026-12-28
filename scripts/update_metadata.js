const fs = require('fs');
const path = require('path');
const jsmediatags = require('jsmediatags');

// Polyfill fetch for Node environments older than 18.
const fetch = global.fetch || require('node-fetch');

const MUSIC_DIR = path.join(__dirname, '..', 'music');
const MANIFEST_FILE = path.join(MUSIC_DIR, 'manifest.json');
const PROXY_URL = 'https://prox.loserbadbakht.workers.dev/';

function getLocalMetadata(filePath) {
    return new Promise((resolve, reject) => {
        jsmediatags.read(filePath, {
            onSuccess: (tag) => resolve(tag.tags),
            onError: reject
        });
    });
}

async function getRemoteMetadata(url) {
    const fetchUrl = url.startsWith(PROXY_URL) ? url : PROXY_URL + url;
    const res = await fetch(fetchUrl);

    if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
    }

    const buffer = Buffer.from(await res.arrayBuffer());

    return new Promise((resolve, reject) => {
        jsmediatags.read(buffer, {
            onSuccess: (tag) => resolve(tag.tags),
            onError: reject
        });
    });
}

// Use the song URL as the cover URL, replacing its file extension with .png.
function coverUrlFromSongUrl(url) {
    if (typeof url !== 'string' || !url) return '';

    // Keep query strings and URL fragments intact.
    return url.replace(/\.[^/.?#]+(?=([?#]|$))/, '.png');
}

function getSongUrl(song) {
    return typeof song === 'string' ? song : song && song.url;
}

function getPlaylistName(data, filename) {
    return data.title || path.basename(filename, '.json');
}

async function processPlaylist(playlistPath) {
    let data;

    try {
        data = JSON.parse(fs.readFileSync(playlistPath, 'utf8'));
    } catch (error) {
        console.warn(`Skipping ${playlistPath}: invalid JSON (${error.message})`);
        return null;
    }

    if (!Array.isArray(data.songs)) {
        console.warn(`Skipping ${playlistPath}: "songs" must be an array.`);
        return null;
    }

    let changed = false;

    for (let i = 0; i < data.songs.length; i++) {
        let song = data.songs[i];
        const url = getSongUrl(song);

        if (!url) continue;

        const needsMetadata =
            typeof song === 'string' ||
            !song.title ||
            !song.artist;

        if (needsMetadata) {
            console.log(`Fetching metadata for: ${url}`);

            const meta = {
                title: 'Untitled',
                artist: 'Unknown Artist'
            };

            try {
                if (/^https?:\/\//i.test(url)) {
                    const tags = await getRemoteMetadata(url);
                    meta.title = tags.title || meta.title;
                    meta.artist = tags.artist || meta.artist;
                } else {
                    const localPath = path.join(MUSIC_DIR, url.replace(/^\/+/, ''));

                    if (fs.existsSync(localPath)) {
                        const tags = await getLocalMetadata(localPath);
                        meta.title = tags.title || meta.title;
                        meta.artist = tags.artist || meta.artist;
                    } else {
                        console.warn(`Local file not found: ${localPath}`);
                    }
                }
            } catch (error) {
                console.warn(`Could not read tags for ${url}: ${error.type || error.message}`);

                const filename = decodeURIComponent(url.split('/').pop().split(/[?#]/)[0]);
                meta.title = filename.replace(/\.[^/.]+$/, '').replace(/_/g, ' ') || meta.title;
            }

            song = typeof song === 'string' ? { url } : { ...song };
            song.title = song.title || meta.title;
            song.artist = song.artist || meta.artist;
        } else {
            song = { ...song };
        }

        const cover = coverUrlFromSongUrl(url);

        if (song.cover !== cover) {
            song.cover = cover;
            changed = true;
        }

        if (needsMetadata) {
            changed = true;
        }

        data.songs[i] = song;
    }

    if (changed) {
        fs.writeFileSync(playlistPath, JSON.stringify(data, null, 2) + '\n');
        console.log(`Updated ${playlistPath}`);
    }

    return data;
}

function writeJsonIfChanged(filePath, data) {
    const content = JSON.stringify(data, null, 2) + '\n';
    const current = fs.existsSync(filePath)
        ? fs.readFileSync(filePath, 'utf8')
        : '';

    if (current !== content) {
        fs.writeFileSync(filePath, content);
        console.log(`Created/updated ${filePath}`);
        return true;
    }

    console.log(`${filePath} is already up to date.`);
    return false;
}

function generateQuestionsManifest() {
    const JSON_DIR = path.join(__dirname, '..', 'json');
    const JSON_MANIFEST_FILE = path.join(JSON_DIR, 'manifest.json');

    if (!fs.existsSync(JSON_DIR)) {
        console.log(`JSON folder not found; skipping: ${JSON_DIR}`);
        return;
    }

    const jsonFiles = fs.readdirSync(JSON_DIR)
        .filter((filename) =>
            filename.toLowerCase().endsWith('.json') &&
            filename.toLowerCase() !== 'manifest.json' &&
            fs.statSync(path.join(JSON_DIR, filename)).isFile()
        )
        .sort((a, b) => a.localeCompare(b));

    const files = [];

    for (const filename of jsonFiles) {
        const filePath = path.join(JSON_DIR, filename);

        try {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));

            const entry = { file: filename };

            if (typeof data.category === 'string' && data.category.trim()) {
                entry.category = data.category.trim();
            }

            if (typeof data.title === 'string' && data.title.trim()) {
                entry.title = data.title.trim();
            }

            files.push(entry);
        } catch (error) {
            console.warn(`Skipping ${filePath}: invalid JSON (${error.message})`);
        }
    }

    writeJsonIfChanged(JSON_MANIFEST_FILE, { files });
    console.log(`Found ${files.length} JSON file(s) for the questions manifest.`);
}

async function main() {
    if (!fs.existsSync(MUSIC_DIR)) {
        throw new Error(`Music folder not found: ${MUSIC_DIR}`);
    }

    // Find every JSON playlist directly inside the music folder.
    // manifest.json itself is excluded.
    const playlistFiles = fs.readdirSync(MUSIC_DIR)
        .filter((filename) =>
            filename.toLowerCase().endsWith('.json') &&
            filename.toLowerCase() !== 'manifest.json' &&
            fs.statSync(path.join(MUSIC_DIR, filename)).isFile()
        )
        .sort((a, b) => a.localeCompare(b));

    const playlists = [];

    for (const filename of playlistFiles) {
        const playlistPath = path.join(MUSIC_DIR, filename);
        const data = await processPlaylist(playlistPath);

        if (!data) continue;

        const firstSong = Array.isArray(data.songs)
            ? data.songs.find((song) => getSongUrl(song))
            : null;

        const firstSongUrl = getSongUrl(firstSong);
        const cover = firstSongUrl ? coverUrlFromSongUrl(firstSongUrl) : '';

        playlists.push({
            name: getPlaylistName(data, filename),
            file: filename,
            cover
        });
    }

    writeJsonIfChanged(MANIFEST_FILE, { playlists });
    console.log(`Found ${playlists.length} music playlist(s).`);

    // Also generate /json/manifest.json from all question JSON files.
    generateQuestionsManifest();
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
