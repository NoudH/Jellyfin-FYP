const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { attachScrollButtons, buildRecommendationEntries, toJellyseerrCardItem } = require('../Jellyfin.Plugin.WatchRecommendations/Integrations/KefinTweaksRecommendations.js');

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.attributes = {};
        this.listeners = {};
        this.dataset = {};
        this.style = {};
        this._className = '';
        this.classList = {
            values: new Set(),
            add: value => this.classList.values.add(value),
            remove: value => this.classList.values.delete(value),
            contains: value => this.classList.values.has(value),
            toggle: (value, force) => {
                const enabled = force ?? !this.classList.values.has(value);
                if (enabled) this.classList.values.add(value);
                else this.classList.values.delete(value);
                return enabled;
            }
        };
    }

    get className() {
        return [...this.classList.values].join(' ');
    }

    set className(value) {
        this.classList.values.clear();
        String(value).split(/\s+/).filter(Boolean).forEach(name => this.classList.values.add(name));
    }

    get isConnected() {
        let current = this;
        while (current) {
            if (current.isDocumentBody) return true;
            current = current.parentElement;
        }
        return false;
    }

    get childElementCount() {
        return this.children.length;
    }

    get firstElementChild() {
        return this.children[0] || null;
    }

    appendChild(child) {
        child.parentElement?.removeChild(child);
        this.children.push(child);
        child.parentElement = this;
        return child;
    }

    insertBefore(child, referenceChild) {
        child.parentElement?.removeChild(child);
        const index = referenceChild ? this.children.indexOf(referenceChild) : -1;
        if (index < 0) this.children.push(child);
        else this.children.splice(index, 0, child);
        child.parentElement = this;
        return child;
    }

    append(...children) {
        children.forEach(child => this.appendChild(child));
    }

    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) {
            this.children.splice(index, 1);
            child.parentElement = null;
        }
        return child;
    }

    remove() {
        this.parentElement?.removeChild(this);
    }

    replaceChildren(...children) {
        [...this.children].forEach(child => this.removeChild(child));
        children.forEach(child => this.appendChild(child));
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
    }

    getAttribute(name) {
        return this.attributes[name] ?? null;
    }

    removeAttribute(name) {
        delete this.attributes[name];
    }

    addEventListener(name, listener) {
        this.listeners[name] = listener;
    }

    removeEventListener(name) {
        delete this.listeners[name];
    }

    scrollBy({ left }) {
        this.scrollLeft += left;
        this.listeners.scroll?.();
    }

    querySelector(selector) {
        const matches = element => selector === '.wr-ktw-track'
            ? element.className.split(/\s+/).includes('wr-ktw-track')
            : selector === '[data-wr-ktw-id="watch-recommendations-kefintweaks"]'
                ? element.dataset.wrKtwId === 'watch-recommendations-kefintweaks'
                : selector === '.cardImageContainer' || selector === '.cardImageIcon'
                    ? element.className.split(/\s+/).includes(selector.slice(1))
                    : false;
        const stack = [...this.children];
        while (stack.length) {
            const element = stack.shift();
            if (matches(element)) return element;
            stack.push(...element.children);
        }
        return null;
    }

    closest(selector) {
        return selector === '.libraryPage:not(.hide) .homeSectionsContainer' && this.isConnected
            ? this
            : null;
    }
}

class FakeDocument {
    constructor() {
        this.readyState = 'loading';
        this.body = null;
        this.head = new FakeElement('head');
        this.listeners = {};
        this.container = null;
    }

    createElement(tagName) {
        return new FakeElement(tagName);
    }

    addEventListener(name, listener) {
        this.listeners[name] = listener;
    }

    dispatch(name) {
        const listener = this.listeners[name];
        delete this.listeners[name];
        listener?.();
    }

    querySelector(selector) {
        return selector === '.libraryPage:not(.hide) .homeSectionsContainer'
            && this.container?.isConnected
            ? this.container
            : null;
    }

    getElementById(id) {
        return [this.head, this.body].filter(Boolean).find(element => {
            if (element.id === id) return true;
            const stack = [...element.children];
            while (stack.length) {
                const child = stack.shift();
                if (child.id === id) return true;
                stack.push(...child.children);
            }
            return false;
        }) ? this.findById(id) : null;
    }

    findById(id) {
        const stack = [this.head, this.body].filter(Boolean);
        while (stack.length) {
            const element = stack.shift();
            if (element.id === id) return element;
            stack.push(...element.children);
        }
        return null;
    }
}

function createBrowserHarness({
    includeExternal = false,
    failSeerrLoad = false,
    recommendationsFixture,
    libraryItemsFixture,
    deferExternalDetails = false,
    deferJeStatus = false,
    failExternalDetailsOnce = false
} = {}) {
    const document = new FakeDocument();
    const timers = [];
    const intervals = [];
    const deferredRequests = [];
    let requestBatch = 0;
    let requestCount = 0;
    const requestedUrls = [];
    const infos = [];
    const warnings = [];
    const deferredExternalDetails = [];
    const deferredJeStatuses = [];
    let currentTime = Date.now();
    let externalDetailsFailures = 0;
    const recommendationId = 'c0d99bc7664544f6b8f2f47d8829c9b0';
    const localCardBuilds = [];
    const registeredLazyImageRoots = [];
    const recommendations = [{
        score: 0.9,
        item: {
            id: recommendationId,
            mediaType: 'Movie',
            name: 'Local movie',
            isInLibrary: true,
            isWatched: false,
            isStarted: false,
            providerIds: {}
        }
    }];
    if (includeExternal) recommendations.push(recommendation('external-id', 'Movie', { tmdbId: 777 }));
    const recommendationResults = recommendationsFixture || recommendations;
    const libraryItems = libraryItemsFixture || [{ Id: recommendationId, Type: 'Movie', Name: 'Local movie' }];
    let jeEnsureCalls = 0;
    let jeCardsCreated = 0;
    const jellyfinEnhanced = includeExternal ? {
        jellyseerrAPI: {
            checkUserStatus: async () => {
                if (!deferJeStatus) return { active: true, userFound: true };
                return new Promise(resolve => deferredJeStatuses.push(() => resolve({ active: true, userFound: true })));
            },
            requestMedia: async () => {},
            fetchMovieDetails: async () => {
                if (failExternalDetailsOnce && externalDetailsFailures++ === 0) {
                    throw new Error('Temporary JE details failure');
                }
                const details = { title: 'External movie', posterPath: '/external.jpg' };
                if (!deferExternalDetails) return details;
                return new Promise(resolve => deferredExternalDetails.push(() => resolve(details)));
            },
            fetchTvShowDetails: async () => ({ title: 'External show', posterPath: '/external.jpg' })
        },
        internals: { jellyseerrUi: {} },
        loader: {
            ensure: async group => {
                assert.equal(group.length, 1);
                assert.equal(group[0], 'seerr');
                jeEnsureCalls++;
                if (failSeerrLoad) throw new Error('JE Seerr module unavailable');
                jellyfinEnhanced.internals.jellyseerrUi.createJellyseerrCard = item => {
                    jeCardsCreated++;
                    const card = new FakeElement('div');
                    card.dataset.cardId = String(item.id);
                    const imageContainer = new FakeElement('div');
                    imageContainer.className = 'cardImageContainer jellyseerr-poster-image';
                    imageContainer.dataset.jePoster = 'https://image.tmdb.org/t/p/w400/external.jpg';
                    card.appendChild(imageContainer);
                    return card;
                };
            }
        }
    } : undefined;
    const window = {
        document,
        location: { origin: 'https://jellyfin.example' },
        URL,
        Date: { now: () => currentTime },
        console: {
            info: (...args) => infos.push(args),
            warn: (...args) => warnings.push(args)
        },
        ApiClient: {
            getCurrentUserId: () => 'user-id',
            getUrl: path => `/${path}`,
            getImageUrl: (id, type, options) => `https://jellyfin.example/Items/${id}/Images/${type}?maxWidth=${options.maxWidth}`,
            getJSON: url => {
                requestedUrls.push(url);
                const result = url.includes('/items') ? { Items: libraryItems } : { recommendations: recommendationResults };
                const currentBatch = requestBatch;
                requestCount++;
                if (currentBatch === 0) {
                    return new Promise(resolve => deferredRequests.push({ resolve, result }));
                }
                return Promise.resolve(result);
            }
        },
        cardBuilder: {
            buildCard: (item, overflowCard, cardFormat) => {
                localCardBuilds.push({ overflowCard, cardFormat });
                const card = new FakeElement('div');
                card.dataset.cardId = String(item?.Id);
                const imageContainer = new FakeElement('a');
                imageContainer.className = 'cardImageContainer defaultCardBackground coveredImage';
                const icon = new FakeElement('span');
                icon.className = 'cardImageIcon';
                imageContainer.appendChild(icon);
                card.appendChild(imageContainer);
                return card;
            },
            registerLazyImagesIn: element => registeredLazyImageRoots.push(element)
        },
        setTimeout: callback => {
            timers.push(callback);
            return timers.length;
        },
        clearTimeout: () => {},
        setInterval: callback => {
            intervals.push(callback);
            return intervals.length;
        },
        addEventListener: () => {},
        MutationObserver: class {
            observe() {}
        }
    };
    if (jellyfinEnhanced) window.JellyfinEnhanced = jellyfinEnhanced;
    window.window = window;
    window.globalThis = window;

    const script = fs.readFileSync(path.join(__dirname, '../Jellyfin.Plugin.WatchRecommendations/Integrations/KefinTweaksRecommendations.js'), 'utf8');
    vm.runInNewContext(script, window);

    return {
        document,
        deferredRequests,
        intervals,
        requestCount: () => requestCount,
        requestedUrls: () => requestedUrls,
        jeEnsureCalls: () => jeEnsureCalls,
        jeCardsCreated: () => jeCardsCreated,
        localCardBuilds: () => localCardBuilds,
        registeredLazyImageRoots: () => registeredLazyImageRoots,
        infos: () => infos,
        warnings: () => warnings,
        deferredExternalDetails,
        deferredJeStatuses,
        advanceTime(milliseconds) {
            currentTime += milliseconds;
        },
        releaseJeStatus() {
            deferredJeStatuses.splice(0).forEach(resolve => resolve());
        },
        releaseExternalDetails() {
            deferredExternalDetails.splice(0).forEach(resolve => resolve());
        },
        startSecondBatch() {
            requestBatch = 1;
        },
        flushTimers() {
            while (timers.length) timers.shift()();
        }
    };
}

async function settleBrowserTasks() {
    await new Promise(resolve => setImmediate(resolve));
}

function recommendation(id, mediaType, { inLibrary = false, tmdbId, watched = false, started = false, score = 0 } = {}) {
    return {
        score,
        item: {
            id,
            mediaType,
            name: id,
            isInLibrary: inLibrary,
            isWatched: watched,
            isStarted: started,
            providerIds: tmdbId ? { Tmdb: String(tmdbId) } : {}
        }
    };
}

test('adds Jellyfin scroll arrows that track and control horizontal scrolling', () => {
    const section = new FakeElement('section');
    const scroller = new FakeElement('div');
    scroller.clientWidth = 100;
    scroller.scrollWidth = 300;
    scroller.scrollLeft = 0;

    const controls = attachScrollButtons(section, scroller, { createElement: tagName => new FakeElement(tagName) });
    const [leftButton, rightButton] = controls.element.children;

    assert.equal(controls.element.className.includes('emby-scrollbuttons'), true);
    assert.equal(leftButton.attributes['data-direction'], 'left');
    assert.equal(rightButton.attributes['data-direction'], 'right');
    assert.equal(leftButton.disabled, true);
    assert.equal(rightButton.disabled, false);

    rightButton.listeners.click();
    assert.equal(scroller.scrollLeft, 80);
    assert.equal(leftButton.disabled, false);

    leftButton.listeners.click();
    assert.equal(scroller.scrollLeft, 0);
    assert.equal(leftButton.disabled, true);

    scroller.scrollWidth = scroller.clientWidth;
    controls.update();
    assert.equal(controls.element.classList.contains('hide'), true);
    controls.disconnect();
});

test('waits for Jellyfin DOM readiness and retries a stale home-screen render', async () => {
    const harness = createBrowserHarness();
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;

    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    assert.equal(harness.requestCount(), 2);

    body.removeChild(container);
    harness.deferredRequests.forEach(request => request.resolve(request.result));
    await settleBrowserTasks();
    body.appendChild(container);
    harness.startSecondBatch();
    harness.intervals.forEach(sync => sync());
    await settleBrowserTasks();

    const section = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    assert.ok(section, 'the integration should mount after a stale first response');
    assert.equal(section.querySelector('.wr-ktw-track').childElementCount, 1);
});

test('logs home-screen gates and recommendation render counts', async () => {
    const harness = createBrowserHarness();
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const messages = harness.infos().map(([message]) => message);
    assert.ok(messages.some(message => message.includes('waiting for the Jellyfin page body')));
    assert.ok(messages.some(message => message.includes('home screen prerequisites are available')));
    assert.ok(messages.some(message => message.includes('recommendation data received')));
    assert.ok(messages.some(message => message.includes('added the recommendations strip')));
    assert.ok(messages.some(message => message.includes('recommendations strip render finished')));

    const renderSummary = harness.infos().find(([message]) => message.includes('recommendations strip render finished'))[1];
    assert.equal(renderSummary.eligibleCount, 1);
    assert.equal(renderSummary.renderedCount, 1);
    assert.equal(renderSummary.inLibraryCards, 1);
    assert.equal(renderSummary.externalCards, 0);
});

test('recreates the recommendations strip if the home screen removes it', async () => {
    const harness = createBrowserHarness();
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const originalSection = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    assert.ok(originalSection, 'the initial recommendations section should render');
    originalSection.remove();

    harness.intervals.forEach(sync => sync());
    await settleBrowserTasks();

    const restoredSection = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    assert.ok(restoredSection, 'the recommendations section should be restored after a home-screen rerender');
    assert.notEqual(restoredSection, originalSection);
    assert.equal(restoredSection.querySelector('.wr-ktw-track').childElementCount, 1);
});

test('loads JE Seerr cards on the home screen before rendering external recommendations', async () => {
    const harness = createBrowserHarness({ includeExternal: true });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const section = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    const track = section?.querySelector('.wr-ktw-track');
    assert.ok(section, 'the recommendations section should be created');
    assert.equal(harness.jeEnsureCalls(), 1, 'JE should load its lazy Seerr card module');
    assert.equal(harness.jeCardsCreated(), 1, 'the JE card factory should render the external title');
    assert.equal(track.childElementCount, 2, 'local and Seerr cards should appear together');
});

test('renders local recommendations while JE user status is still loading', async () => {
    const harness = createBrowserHarness({ includeExternal: true, deferJeStatus: true });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const track = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]')
        ?.querySelector('.wr-ktw-track');
    assert.ok(track, 'local cards should not wait for JE user status');
    assert.equal(track.childElementCount, 1);
    assert.equal(track.children[0].dataset.cardId, 'c0d99bc7664544f6b8f2f47d8829c9b0');

    harness.releaseJeStatus();
    await settleBrowserTasks();
    assert.equal(track.childElementCount, 2, 'the external card should join after JE is ready');
});

test('keeps local cards when JE cannot load its Seerr card module', async () => {
    const harness = createBrowserHarness({ includeExternal: true, failSeerrLoad: true });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const section = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    const track = section?.querySelector('.wr-ktw-track');
    assert.ok(section, 'local recommendations should still render');
    assert.equal(harness.jeEnsureCalls(), 1);
    assert.equal(harness.jeCardsCreated(), 0);
    assert.equal(track.childElementCount, 1);
    assert.equal(harness.warnings().length, 1);
});

test('retries missing external cards after a short backoff while keeping local cards visible', async () => {
    const harness = createBrowserHarness({ includeExternal: true, failExternalDetailsOnce: true });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const track = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]')
        ?.querySelector('.wr-ktw-track');
    assert.ok(track, 'the local card should remain visible after the external lookup fails');
    assert.equal(track.childElementCount, 1);

    harness.intervals.forEach(sync => sync());
    await settleBrowserTasks();
    assert.equal(harness.requestCount(), 2, 'the failed external lookup should respect the retry backoff');

    harness.advanceTime(30_001);
    harness.intervals.forEach(sync => sync());
    await settleBrowserTasks();

    assert.equal(track.childElementCount, 2, 'the external card should appear after the retry succeeds');
    assert.equal(harness.jeCardsCreated(), 1);
});

test('renders local recommendations while Seerr cards are still loading, then preserves all ranked cards', async () => {
    const recommendationResults = Array.from({ length: 20 }, (_, index) => {
        if (index % 2 === 0) {
            return recommendation(`local-${index}`, 'Movie', { inLibrary: true, score: 1 - index / 100 });
        }
        return recommendation(`external-${index}`, 'Movie', { tmdbId: 1000 + index, score: 1 - index / 100 });
    });
    const libraryItems = recommendationResults
        .filter(result => result.item.isInLibrary)
        .map(result => ({ Id: result.item.id, Type: 'Movie', Name: result.item.name }));
    const harness = createBrowserHarness({
        includeExternal: true,
        recommendationsFixture: recommendationResults,
        libraryItemsFixture: libraryItems,
        deferExternalDetails: true
    });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const track = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]')
        ?.querySelector('.wr-ktw-track');
    assert.ok(track);
    assert.equal(track.childElementCount, 10, 'all local cards should appear without waiting for Seerr');

    for (let batch = 0; batch < 5; batch++) {
        harness.releaseExternalDetails();
        await settleBrowserTasks();
    }
    assert.equal(track.childElementCount, 20, 'all local and external cards should eventually appear');
    assert.deepEqual(track.children.map(card => card.dataset.cardId), recommendationResults.map(result =>
        result.item.isInLibrary ? result.item.id : result.item.providerIds.Tmdb));
});

test('limits the strip to 20 cards and fills missing local poster URLs', async () => {
    const recommendationResults = Array.from({ length: 30 }, (_, index) =>
        recommendation(`local-${index}`, 'Movie', { inLibrary: true, score: 1 - index / 100 }));
    const libraryItems = recommendationResults.map(result => ({
        Id: result.item.id,
        Type: 'Movie',
        Name: result.item.name
    }));
    const harness = createBrowserHarness({ recommendationsFixture: recommendationResults, libraryItemsFixture: libraryItems });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const section = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    const track = section?.querySelector('.wr-ktw-track');
    assert.ok(track);
    assert.equal(track.childElementCount, 20);
    assert.ok(harness.requestedUrls().some(url => url.includes('/recommendations/items?limit=20')));
    const imageContainer = track.firstElementChild.querySelector('.cardImageContainer');
    assert.equal(imageContainer.getAttribute('data-src'), 'https://jellyfin.example/Items/local-0/Images/Primary?maxWidth=420');
    assert.match(imageContainer.style.backgroundImage, /Items\/local-0\/Images\/Primary/);
    assert.equal(imageContainer.classList.contains('defaultCardBackground'), false);
    assert.equal(imageContainer.querySelector('.cardImageIcon'), null);
});

test('builds local cards at JE overflow size and leaves Seerr poster handling to JE', async () => {
    const harness = createBrowserHarness({ includeExternal: true });
    const body = new FakeElement('body');
    body.isDocumentBody = true;
    const container = new FakeElement('div');
    body.appendChild(container);
    harness.document.container = container;
    harness.document.body = body;
    harness.document.readyState = 'interactive';
    harness.startSecondBatch();
    harness.document.dispatch('DOMContentLoaded');
    harness.flushTimers();
    await settleBrowserTasks();

    const section = container.querySelector('[data-wr-ktw-id="watch-recommendations-kefintweaks"]');
    const track = section?.querySelector('.wr-ktw-track');
    assert.ok(track);
    assert.deepEqual(harness.localCardBuilds()[0], { overflowCard: true, cardFormat: 'portrait' });
    assert.ok(harness.registeredLazyImageRoots().some(element => element.className.includes('wr-ktw-track')));
    const externalCard = track.children.find(card => card.dataset.cardId === '777');
    const externalImageContainer = externalCard.querySelector('.cardImageContainer');
    assert.equal(externalImageContainer.style.backgroundImage, undefined);
    assert.equal(externalImageContainer.dataset.jePoster, 'https://image.tmdb.org/t/p/w400/external.jpg');
});

test('preserves ranked mixed order and resolves library recommendations to DTOs', () => {
    const localId = 'c0d99bc7664544f6b8f2f47d8829c9b0';
    const localDto = { Id: localId, Type: 'Series', Name: 'Local show' };
    const entries = buildRecommendationEntries([
        recommendation('external', 'Movie', { tmdbId: 100, score: 0.9 }),
        recommendation(localId, 'Series', { inLibrary: true, score: 0.8 })
    ], [localDto], true);

    assert.deepEqual(entries.map(entry => entry.item.id), ['external', localId]);
    assert.equal(entries[0].isInLibrary, false);
    assert.equal(entries[0].tmdbId, 100);
    assert.equal(entries[1].libraryItem, localDto);
});

test('matches local recommendations when recommendation and DTO GUID formats differ', () => {
    const compactId = 'c0d99bc7664544f6b8f2f47d8829c9b0';
    const localDto = { Id: 'c0d99bc7-6645-44f6-b8f2-f47d8829c9b0', Type: 'Movie' };

    const entries = buildRecommendationEntries([
        recommendation(compactId, 'Movie', { inLibrary: true })
    ], [localDto], false);

    assert.equal(entries.length, 1);
    assert.equal(entries[0].libraryItem, localDto);
    assert.equal(entries[0].isInLibrary, true);
});

test('uses the Jellyfin item Type when DTO MediaType is the generic Video media type', () => {
    const itemId = 'c0d99bc7664544f6b8f2f47d8829c9b0';
    const localDto = { Id: itemId, Type: 'Movie', MediaType: 'Video' };

    const entries = buildRecommendationEntries([
        recommendation(itemId, 'Movie', { inLibrary: true })
    ], [localDto], false);

    assert.equal(entries.length, 1);
    assert.equal(entries[0].libraryItem, localDto);
});

test('adapts external recommendations to Jellyfin Enhanced Seerr card data', () => {
    const cardItem = toJellyseerrCardItem({
        item: { name: 'A Local Name', overview: 'A short overview' },
        mediaType: 'tv',
        tmdbId: 321,
        isInLibrary: false
    }, {
        name: 'A Show',
        poster_path: '/poster.jpg',
        vote_average: 8.2,
        first_air_date: '2024-01-02',
        mediaInfo: { jellyfinMediaId: 'stale-id', status: 1 }
    });

    assert.equal(cardItem.id, 321);
    assert.equal(cardItem.mediaType, 'tv');
    assert.equal(cardItem.title, 'A Show');
    assert.equal(cardItem.posterPath, '/poster.jpg');
    assert.equal(cardItem.voteAverage, 8.2);
    assert.equal(cardItem.firstAirDate, '2024-01-02');
    assert.equal(cardItem.overview, 'A short overview');
    assert.equal(cardItem.mediaInfo.status, 1);
    assert.equal(cardItem.mediaInfo.jellyfinMediaId, undefined);
});

test('keeps library results available and omits off-library titles when JE is unavailable', () => {
    const localId = 'c0d99bc7664544f6b8f2f47d8829c9b0';
    const localDto = { Id: localId, Type: 'Movie', Name: 'Local movie' };
    const entries = buildRecommendationEntries([
        recommendation('external', 'Movie', { tmdbId: 100, score: 0.9 }),
        recommendation(localId, 'Movie', { inLibrary: true, score: 0.8 })
    ], [localDto], false);

    assert.deepEqual(entries.map(entry => entry.libraryItem), [localDto]);
});

test('prefers a newly imported library match over a stale external cache entry', () => {
    const localDto = { Id: '7d1d1d1d7d1d1d1d7d1d1d1d7d1d1d1d', Type: 'Movie', ProviderIds: { Tmdb: '100' } };
    const entries = buildRecommendationEntries([
        recommendation('external', 'Movie', { tmdbId: 100, score: 0.9 })
    ], [localDto], false);

    assert.equal(entries.length, 1);
    assert.equal(entries[0].isInLibrary, true);
    assert.equal(entries[0].libraryItem, localDto);
});

test('excludes watched, started, unsupported, unresolvable, and duplicate recommendations', () => {
    const localId = 'c0d99bc7664544f6b8f2f47d8829c9b0';
    const localDto = { Id: localId, Type: 'Movie', ProviderIds: { Tmdb: '100' } };
    const entries = buildRecommendationEntries([
        recommendation('watched', 'Movie', { tmdbId: 1, watched: true }),
        recommendation('started', 'Series', { tmdbId: 2, started: true }),
        recommendation('music', 'Audio', { tmdbId: 3 }),
        { score: 0.7, item: { id: 'unknown', mediaType: 'Movie', providerIds: { Tmdb: '4' } } },
        recommendation('missing-tmdb', 'Movie'),
        recommendation('external', 'Movie', { tmdbId: 100, score: 0.9 }),
        recommendation(localId, 'Movie', { inLibrary: true, tmdbId: 100, score: 0.8 })
    ], [localDto], true);

    assert.equal(entries.length, 1);
    assert.equal(entries[0].libraryItem, localDto);
});