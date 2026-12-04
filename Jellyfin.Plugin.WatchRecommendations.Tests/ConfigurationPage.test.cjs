const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const pagePath = path.join(__dirname, '../Jellyfin.Plugin.WatchRecommendations/Configuration/ConfigurationPage.html');
const pageHtml = fs.readFileSync(pagePath, 'utf8');
const script = pageHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const fieldIds = ['similarityWeight', 'ratingWeight', 'recencyWeight', 'inLibraryBoost'];

function runPage(getPluginConfiguration) {
    const inputs = Object.fromEntries(fieldIds.map(id => {
        let value = '';
        const input = {};
        Object.defineProperty(input, 'value', {
            get: () => value,
            set: nextValue => { value = String(nextValue); }
        });
        return [id, input];
    }));
    const status = { textContent: '' };
    const submitButton = { disabled: false };
    const form = {
        addEventListener() {},
        querySelector: () => submitButton
    };
    const page = {
        dataset: {},
        querySelector(selector) {
            if (selector === '.wr-settings-form') return form;
            if (selector === '.wr-settings-status') return status;
            return inputs[selector.slice(1)];
        }
    };

    vm.runInNewContext(script, {
        document: { querySelector: () => page },
        ApiClient: { getPluginConfiguration },
        console: { warn() {} }
    });

    return {
        inputs,
        status,
        values: () => fieldIds.map(id => inputs[id].value)
    };
}

test('shows defaults while settings load, then displays saved values', async () => {
    let resolveConfiguration;
    const page = runPage(() => new Promise(resolve => { resolveConfiguration = resolve; }));

    assert.deepEqual(page.values(), ['75', '15', '10', '3']);

    resolveConfiguration({
        similarityWeight: 0.4,
        ratingWeight: 0.2,
        recencyWeight: 0.3,
        inLibraryBoost: 0.05
    });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(page.values(), ['40', '20', '30', '5']);
});

test('keeps defaults visible when settings cannot be loaded', async () => {
    const page = runPage(async () => { throw new Error('configuration unavailable'); });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(page.values(), ['75', '15', '10', '3']);
    assert.match(page.status.textContent, /Could not load settings/);
});