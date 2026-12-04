const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const pagePath = path.join(__dirname, '../Jellyfin.Plugin.WatchRecommendations/Configuration/ConfigurationPage.html');
const pageHtml = fs.readFileSync(pagePath, 'utf8');
const projectPath = path.join(__dirname, '../Jellyfin.Plugin.WatchRecommendations/Jellyfin.Plugin.WatchRecommendations.csproj');
const projectFile = fs.readFileSync(projectPath, 'utf8');
const script = pageHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const fieldIds = [
    'similarityWeight',
    'ratingWeight',
    'recencyWeight',
    'inLibraryBoost',
    'recentHistoryBoost',
    'favoriteHistoryBoost',
    'recentHistoryBoostDecayDays'
];

test('uses a full HTML document with its inline script inside the Jellyfin page root', () => {
    assert.match(pageHtml, /^<!DOCTYPE html>\s*<html lang="en">/);
    assert.match(pageHtml, /<head>[\s\S]*<\/head>\s*<body>/);
    assert.match(pageHtml, /<div data-role="page" class="page type-interior pluginConfigurationPage">/);
    assert.match(pageHtml, /<script>[\s\S]*<\/script>\s*<\/div>\s*<\/body>\s*<\/html>$/);
    assert.doesNotMatch(pageHtml, /data-controller=/);
    assert.doesNotMatch(projectFile, /Configuration\\ConfigurationPage\.js/);
    assert.ok(script);
});

test('builds setting selectors without template interpolation syntax', () => {
    assert.doesNotMatch(script, /querySelector\(`#\$\{field\.id\}`\)/);
    assert.equal((script.match(/querySelector\('#' \+ field\.id\)/g) ?? []).length, 2);
});

function runPage(getPluginConfiguration, updatePluginConfiguration = async () => {}) {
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
    const page = createPage();
    let submitHandler;

    vm.runInNewContext(script, {
        document: { querySelector: selector => selector === '.wr-settings' ? page : null },
        ApiClient: { getPluginConfiguration, updatePluginConfiguration },
        console: { warn() {} }
    });

    return {
        inputs,
        status,
        values: () => fieldIds.map(id => inputs[id].value),
        submit: event => submitHandler(event ?? { preventDefault() {} })
    };

    function createPage() {
        const form = {
            addEventListener(eventName, handler) {
                if (eventName === 'submit') submitHandler = handler;
            },
            querySelector: () => submitButton
        };
        const settings = {
            dataset: {},
            querySelector(selector) {
                if (selector === '.wr-settings-form') return form;
                if (selector === '.wr-settings-status') return status;
                return inputs[selector.slice(1)];
            }
        };
        return settings;
    }
}

test('shows defaults while settings load, then displays saved values', async () => {
    let resolveConfiguration;
    const page = runPage(() => new Promise(resolve => { resolveConfiguration = resolve; }));

    assert.deepEqual(page.values(), ['75', '15', '10', '3', '25', '50', '180']);

    resolveConfiguration({
        similarityWeight: 0.4,
        ratingWeight: 0.2,
        recencyWeight: 0.3,
        inLibraryBoost: 0.05,
        recentHistoryBoost: 0.4,
        favoriteHistoryBoost: 0.6,
        recentHistoryBoostDecayDays: 90
    });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(page.values(), ['40', '20', '30', '5', '40', '60', '90']);
});

test('keeps defaults visible when settings cannot be loaded', async () => {
    const page = runPage(async () => { throw new Error('configuration unavailable'); });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(page.values(), ['75', '15', '10', '3', '25', '50', '180']);
    assert.match(page.status.textContent, /Could not load settings/);
});

test('initializes settings when Jellyfin executes the script in the page root', async () => {
    let configurationRequests = 0;
    const page = runPage(async () => {
        configurationRequests++;
        return { SimilarityWeight: 0.4 };
    });

    assert.deepEqual(page.values(), ['75', '15', '10', '3', '25', '50', '180']);
    assert.equal(configurationRequests, 1);

    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(page.values(), ['40', '15', '10', '3', '25', '50', '180']);
});

test('saves similarity boosts as fractions and decay as days', async () => {
    let savedConfiguration;
    const page = runPage(
        async () => ({ SimilarityWeight: 0.75, RatingWeight: 0.15, RecencyWeight: 0.1, InLibraryBoost: 0.03 }),
        async (_pluginId, configuration) => { savedConfiguration = { ...configuration }; }
    );
    await new Promise(resolve => setImmediate(resolve));

    page.inputs.recentHistoryBoost.value = '40';
    page.inputs.favoriteHistoryBoost.value = '70';
    page.inputs.recentHistoryBoostDecayDays.value = '90';
    await page.submit();

    assert.equal(savedConfiguration.RecentHistoryBoost, 0.4);
    assert.equal(savedConfiguration.FavoriteHistoryBoost, 0.7);
    assert.equal(savedConfiguration.RecentHistoryBoostDecayDays, 90);
    assert.equal(page.status.textContent, 'Saved. The next scheduled rebuild will use these settings.');
});

test('bounds similarity boosts and recent-history decay before saving', async () => {
    let savedConfiguration;
    const page = runPage(
        async () => ({}),
        async (_pluginId, configuration) => { savedConfiguration = { ...configuration }; }
    );
    await new Promise(resolve => setImmediate(resolve));

    page.inputs.recentHistoryBoost.value = '150';
    page.inputs.favoriteHistoryBoost.value = '-10';
    page.inputs.recentHistoryBoostDecayDays.value = '5000';
    await page.submit();

    assert.equal(savedConfiguration.RecentHistoryBoost, 1);
    assert.equal(savedConfiguration.FavoriteHistoryBoost, 0);
    assert.equal(savedConfiguration.RecentHistoryBoostDecayDays, 3650);
    assert.equal(page.inputs.recentHistoryBoost.value, '100');
    assert.equal(page.inputs.favoriteHistoryBoost.value, '0');
    assert.equal(page.inputs.recentHistoryBoostDecayDays.value, '3650');
});