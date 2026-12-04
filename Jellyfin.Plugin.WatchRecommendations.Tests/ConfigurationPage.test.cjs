const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const pagePath = path.join(__dirname, '../Jellyfin.Plugin.WatchRecommendations/Configuration/ConfigurationPage.html');
const pageHtml = fs.readFileSync(pagePath, 'utf8');
const script = pageHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const fieldIds = [
    'similarityWeight',
    'ratingWeight',
    'recencyWeight',
    'inLibraryBoost',
    'recentHistoryBoost',
    'recentHistoryBoostDecayDays'
];

function runPage(getPluginConfiguration, pageInitiallyAvailable = true, updatePluginConfiguration = async () => {}) {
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
    let page = pageInitiallyAvailable ? createPage() : null;
    let observerCallback;
    let observerDisconnected = false;
    let submitHandler;

    vm.runInNewContext(script, {
        document: {
            documentElement: {},
            querySelector: () => page
        },
        ApiClient: { getPluginConfiguration, updatePluginConfiguration },
        MutationObserver: function (callback) {
            observerCallback = callback;
            return {
                observe() {},
                disconnect() { observerDisconnected = true; }
            };
        },
        console: { warn() {} }
    });

    return {
        inputs,
        status,
        values: () => fieldIds.map(id => inputs[id].value),
        submit: event => submitHandler(event ?? { preventDefault() {} }),
        attachPage() {
            page = createPage();
            observerCallback();
        },
        observerDisconnected: () => observerDisconnected
    };

    function createPage() {
        const form = {
            addEventListener(eventName, handler) {
                if (eventName === 'submit') submitHandler = handler;
            },
            querySelector: () => submitButton
        };
        return {
            dataset: {},
            querySelector(selector) {
                if (selector === '.wr-settings-form') return form;
                if (selector === '.wr-settings-status') return status;
                return inputs[selector.slice(1)];
            }
        };
    }
}

test('shows defaults while settings load, then displays saved values', async () => {
    let resolveConfiguration;
    const page = runPage(() => new Promise(resolve => { resolveConfiguration = resolve; }));

    assert.deepEqual(page.values(), ['75', '15', '10', '3', '25', '180']);

    resolveConfiguration({
        similarityWeight: 0.4,
        ratingWeight: 0.2,
        recencyWeight: 0.3,
        inLibraryBoost: 0.05,
        recentHistoryBoost: 0.4,
        recentHistoryBoostDecayDays: 90
    });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(page.values(), ['40', '20', '30', '5', '40', '90']);
});

test('keeps defaults visible when settings cannot be loaded', async () => {
    const page = runPage(async () => { throw new Error('configuration unavailable'); });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(page.values(), ['75', '15', '10', '3', '25', '180']);
    assert.match(page.status.textContent, /Could not load settings/);
});

test('waits for the embedded page to enter the document before initializing', async () => {
    let configurationRequests = 0;
    const page = runPage(async () => {
        configurationRequests++;
        return { SimilarityWeight: 0.4 };
    }, false);

    assert.deepEqual(page.values(), ['', '', '', '', '', '']);
    assert.equal(configurationRequests, 0);

    page.attachPage();
    assert.deepEqual(page.values(), ['75', '15', '10', '3', '25', '180']);
    assert.equal(configurationRequests, 1);
    assert.equal(page.observerDisconnected(), true);

    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(page.values(), ['40', '15', '10', '3', '25', '180']);
});

test('saves the recent-history boost as a fraction and decay as days', async () => {
    let savedConfiguration;
    const page = runPage(
        async () => ({ SimilarityWeight: 0.75, RatingWeight: 0.15, RecencyWeight: 0.1, InLibraryBoost: 0.03 }),
        true,
        async (_pluginId, configuration) => { savedConfiguration = { ...configuration }; }
    );
    await new Promise(resolve => setImmediate(resolve));

    page.inputs.recentHistoryBoost.value = '40';
    page.inputs.recentHistoryBoostDecayDays.value = '90';
    await page.submit();

    assert.equal(savedConfiguration.RecentHistoryBoost, 0.4);
    assert.equal(savedConfiguration.RecentHistoryBoostDecayDays, 90);
    assert.equal(page.status.textContent, 'Saved. The next scheduled rebuild will use these settings.');
});

test('bounds recent-history settings before saving', async () => {
    let savedConfiguration;
    const page = runPage(
        async () => ({}),
        true,
        async (_pluginId, configuration) => { savedConfiguration = { ...configuration }; }
    );
    await new Promise(resolve => setImmediate(resolve));

    page.inputs.recentHistoryBoost.value = '150';
    page.inputs.recentHistoryBoostDecayDays.value = '5000';
    await page.submit();

    assert.equal(savedConfiguration.RecentHistoryBoost, 1);
    assert.equal(savedConfiguration.RecentHistoryBoostDecayDays, 3650);
    assert.equal(page.inputs.recentHistoryBoost.value, '100');
    assert.equal(page.inputs.recentHistoryBoostDecayDays.value, '3650');
});