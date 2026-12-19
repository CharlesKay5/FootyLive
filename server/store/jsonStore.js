'use strict';

const fs = require('fs/promises');
const path = require('path');

const NAME_RE = /^[A-Za-z0-9_.-]+$/;

/**
 * Tiny JSON-file store. Writes are atomic (temp file + rename) and serialised per key,
 * so a crash or two overlapping writes can never leave a half-written file.
 */
function createJsonStore(dir) {
    const queues = new Map();

    function fileFor(name) {
        if (!NAME_RE.test(name) || name.includes('..')) throw new Error(`Invalid store key: ${name}`);
        return path.join(dir, `${name}.json`);
    }

    async function read(name) {
        try {
            return JSON.parse(await fs.readFile(fileFor(name), 'utf8'));
        } catch (err) {
            if (err.code === 'ENOENT') return null;
            throw err;
        }
    }

    function write(name, data) {
        const file = fileFor(name);
        const previous = queues.get(name) || Promise.resolve();
        const next = previous.catch(() => {}).then(async () => {
            await fs.mkdir(path.dirname(file), { recursive: true });
            const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
            await fs.writeFile(tmp, JSON.stringify(data));
            await fs.rename(tmp, file);
        });
        queues.set(name, next);
        next.finally(() => { if (queues.get(name) === next) queues.delete(name); }).catch(() => {});
        return next;
    }

    return { read, write };
}

module.exports = { createJsonStore };
