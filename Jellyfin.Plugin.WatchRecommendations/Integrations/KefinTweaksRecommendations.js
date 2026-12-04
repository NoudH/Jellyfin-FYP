(function (root) {
    'use strict';

    const MAX_RESULTS = 20;
    const MAX_CONCURRENT_SEERR_LOOKUPS = 4;
    const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
    const SECTION_ID = 'watch-recommendations-kefintweaks';

    function log(message, details) {
        const info = root.console?.info;
        if (typeof info === 'function') {
            info.call(root.console, `Watch Recommendations: ${message}`, ...(details === undefined ? [] : [details]));
        }
    }

    function read(item, camelName, pascalName) {
        return item?.[camelName] ?? item?.[pascalName];
    }

    function normalizeMediaType(item) {
        const type = String(read(item, 'type', 'Type') || read(item, 'mediaType', 'MediaType') || '').toLowerCase();
        if (type === 'movie' || type === 'movies') return 'movie';
        if (type === 'series' || type === 'tv' || type === 'show' || type === 'shows') return 'tv';
        return null;
    }

    function getProviderIds(item) {
        return read(item, 'providerIds', 'ProviderIds') || {};
    }

    function getProviderIdentity(item, mediaType) {
        const providerIds = getProviderIds(item);
        for (const provider of ['Tmdb', 'Imdb']) {
            const value = Object.entries(providerIds)
                .find(([key, id]) => key.toLowerCase() === provider.toLowerCase() && id != null && String(id).trim())?.[1];
            if (value != null) return `${mediaType}:${provider.toLowerCase()}:${String(value).trim().toLowerCase()}`;
        }
        const id = read(item, 'id', 'Id');
        return id ? `${mediaType}:jellyfin:${String(id).toLowerCase()}` : null;
    }

    function getTmdbId(item) {
        const providerIds = getProviderIds(item);
        const value = Object.entries(providerIds)
            .find(([key, id]) => key.toLowerCase() === 'tmdb' && id != null)?.[1];
        const tmdbId = Number(value);
        return Number.isSafeInteger(tmdbId) && tmdbId > 0 ? tmdbId : null;
    }

    function normalizeItemId(id) {
        if (id == null || id === '') return null;

        const value = String(id).toLowerCase();
        const compactGuid = value.replace(/[-{}]/g, '');
        return /^[0-9a-f]{32}$/.test(compactGuid) ? compactGuid : value;
    }

    function buildRecommendationEntries(recommendations, libraryItems, includeExternal) {
        const byId = new Map();
        const byProviderId = new Map();

        for (const libraryItem of libraryItems || []) {
            const mediaType = normalizeMediaType(libraryItem);
            if (!mediaType) continue;

            const id = normalizeItemId(read(libraryItem, 'id', 'Id'));
            if (id) byId.set(id, libraryItem);
            const identity = getProviderIdentity(libraryItem, mediaType);
            if (identity && !identity.includes(':jellyfin:')) byProviderId.set(identity, libraryItem);
        }

        const entries = [];
        const seen = new Set();
        for (const recommendation of recommendations || []) {
            const item = read(recommendation, 'item', 'Item');
            if (!item || read(item, 'isStarted', 'IsStarted') || read(item, 'isWatched', 'IsWatched')) continue;

            const mediaType = normalizeMediaType(item);
            if (!mediaType) continue;

            const id = normalizeItemId(read(item, 'id', 'Id'));
            const providerIdentity = getProviderIdentity(item, mediaType);
            const localItem = (id ? byId.get(id) : null)
                || (providerIdentity ? byProviderId.get(providerIdentity) : null);
            const isInLibrary = Boolean(localItem);
            const libraryFlag = read(item, 'isInLibrary', 'IsInLibrary');
            if (!isInLibrary && libraryFlag !== false) continue;
            if (!isInLibrary && (!includeExternal || !getTmdbId(item))) continue;

            const identity = providerIdentity || (localItem ? getProviderIdentity(localItem, mediaType) : null);
            if (identity && seen.has(identity)) continue;
            if (identity) seen.add(identity);

            const rawScore = read(recommendation, 'score', 'Score');
            const score = rawScore == null || rawScore === '' ? Number.NaN : Number(rawScore);
            entries.push({
                item,
                libraryItem: localItem,
                mediaType,
                isInLibrary,
                tmdbId: getTmdbId(item),
                score: Number.isFinite(score) ? score : null
            });
            if (entries.length >= MAX_RESULTS) break;
        }

        return entries;
    }

    function toJellyseerrCardItem(entry, details) {
        if (!entry?.tmdbId || !details) return null;

        const recommendation = entry.item || {};
        const rawVoteAverage = details.voteAverage ?? details.vote_average ?? read(recommendation, 'communityRating', 'CommunityRating');
        const voteAverage = Number(rawVoteAverage);
        const mediaInfo = details.mediaInfo && typeof details.mediaInfo === 'object' ? { ...details.mediaInfo } : {};
        delete mediaInfo.jellyfinMediaId;
        delete mediaInfo.jellyfinMediaId4k;

        const premiereDate = read(recommendation, 'premiereDate', 'PremiereDate');
        const date = premiereDate ? String(premiereDate).slice(0, 10) : undefined;
        const name = details.title || details.name || read(recommendation, 'name', 'Name') || 'Untitled';

        return {
            ...details,
            id: entry.tmdbId,
            mediaType: entry.mediaType,
            title: name,
            name,
            overview: details.overview || read(recommendation, 'overview', 'Overview') || '',
            posterPath: details.posterPath || details.poster_path || null,
            voteAverage: Number.isFinite(voteAverage) ? voteAverage : 0,
            releaseDate: details.releaseDate || details.release_date || (entry.mediaType === 'movie' ? date : undefined),
            firstAirDate: details.firstAirDate || details.first_air_date || (entry.mediaType === 'tv' ? date : undefined),
            mediaInfo
        };
    }

    function attachScrollButtons(section, scroller, documentRef = root.document, ResizeObserverImpl = root.ResizeObserver) {
        const scrollButtons = documentRef.createElement('div');
        scrollButtons.className = 'emby-scrollbuttons padded-right hide';

        function createButton(direction) {
            const button = documentRef.createElement('button');
            button.type = 'button';
            button.className = 'emby-scrollbuttons-button paper-icon-button-light';
            button.setAttribute('data-ripple', 'false');
            button.setAttribute('data-direction', direction);
            button.setAttribute('title', direction === 'left' ? 'Previous' : 'Next');
            button.setAttribute('aria-label', direction === 'left' ? 'Scroll recommendations left' : 'Scroll recommendations right');
            button.disabled = true;

            const icon = documentRef.createElement('span');
            icon.className = `material-icons chevron_${direction}`;
            icon.setAttribute('aria-hidden', 'true');
            button.appendChild(icon);
            button.addEventListener('click', () => {
                scroller.scrollBy({
                    left: (direction === 'left' ? -1 : 1) * scroller.clientWidth * 0.8,
                    behavior: 'smooth'
                });
            });
            return button;
        }

        const leftButton = createButton('left');
        const rightButton = createButton('right');
        scrollButtons.appendChild(leftButton);
        scrollButtons.appendChild(rightButton);

        function update() {
            const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
            leftButton.disabled = scroller.scrollLeft <= 1;
            rightButton.disabled = scroller.scrollLeft >= maxScroll - 1;
            scrollButtons.classList.toggle('hide', maxScroll <= 1);
        }

        section.appendChild(scrollButtons);
        scroller.addEventListener('scroll', update, { passive: true });

        let resizeObserver;
        if (typeof ResizeObserverImpl === 'function') {
            resizeObserver = new ResizeObserverImpl(update);
            resizeObserver.observe(scroller);
            if (scroller.firstElementChild) resizeObserver.observe(scroller.firstElementChild);
        }

        update();
        return {
            element: scrollButtons,
            update,
            disconnect() {
                resizeObserver?.disconnect();
                scroller.removeEventListener('scroll', update);
            }
        };
    }

    const helpers = { attachScrollButtons, buildRecommendationEntries, getTmdbId, normalizeMediaType, toJellyseerrCardItem };
    if (typeof module === 'object' && module.exports) module.exports = helpers;
    if (!root.document) return;
    if (root.__watchRecommendationsKefinTweaksLoaded) {
        log('already initialized; ignoring duplicate script load');
        return;
    }
    root.__watchRecommendationsKefinTweaksLoaded = true;

    let observer;
    let syncTimer;
    let requestVersion = 0;
    let activeContainer = null;
    let activeUserId = null;
    let lastLoadedAt = 0;
    let lastLoadSucceeded = false;
    let lastLoadHadCards = false;
    let lastLoadIncomplete = false;
    let retryAfter = 0;
    let activeLoad = null;
    let lastHomeGate = null;
    const staleLoadLogKeys = new Set();

    function logHomeGate(key, message, details) {
        if (lastHomeGate === key) return;
        lastHomeGate = key;
        log(message, details);
    }

    function describeError(error) {
        const description = {};
        if (error?.name) description.error = String(error.name);
        const status = error?.status ?? error?.response?.status;
        if (status != null) description.status = status;
        return description;
    }

    function currentUserId() {
        try {
            return root.ApiClient?.getCurrentUserId?.() || null;
        } catch (_) {
            return null;
        }
    }

    function currentJeApi() {
        return root.JellyfinEnhanced?.jellyseerrAPI || null;
    }

    function getJellyseerrCardFactory(je) {
        const publicUi = je?.jellyseerrUI;
        if (typeof publicUi?.createJellyseerrCard === 'function') {
            return { owner: publicUi, create: publicUi.createJellyseerrCard };
        }

        const internalUi = je?.internals?.jellyseerrUi;
        if (typeof internalUi?.createJellyseerrCard === 'function') {
            return { owner: internalUi, create: internalUi.createJellyseerrCard };
        }

        return null;
    }

    async function ensureJellyseerrCardFactory(je) {
        let factory = getJellyseerrCardFactory(je);
        if (factory) {
            log('JE Seerr card factory is already available');
            return factory;
        }
        if (typeof je?.loader?.ensure !== 'function') {
            console.warn('Watch Recommendations: JE does not expose its component loader');
            return null;
        }

        try {
            log('loading JE Seerr card component');
            await je.loader.ensure(['seerr']);
        } catch (error) {
            console.warn('Watch Recommendations: failed to load JE Seerr cards', error);
            return null;
        }

        factory = getJellyseerrCardFactory(je);
        if (!factory) {
            console.warn('Watch Recommendations: JE Seerr cards loaded without exposing a card factory');
        } else {
            log('JE Seerr card component loaded');
        }
        return factory;
    }

    function isCurrent(version, userId, container, stage) {
        let reason = null;
        if (version !== requestVersion) reason = 'a newer load replaced this one';
        else if (userId !== currentUserId()) reason = 'the signed-in user changed';
        else if (!container?.isConnected) reason = 'the home container was detached';
        else if (!container.closest('.libraryPage:not(.hide) .homeSectionsContainer')) reason = 'the home container is no longer active';

        if (reason) {
            const key = `${version}:${stage}:${reason}`;
            if (!staleLoadLogKeys.has(key)) {
                staleLoadLogKeys.add(key);
                log('discarding an outdated result', { stage, reason });
            }
            return false;
        }

        return true;
    }

    function addStyles() {
        if (root.document.getElementById(`${SECTION_ID}-styles`)) return;
        const style = root.document.createElement('style');
        style.id = `${SECTION_ID}-styles`;
        style.textContent = `.wr-ktw-section { order: 1000; }`;
        root.document.head.appendChild(style);
    }

    function createSection(container) {
        let section = container.querySelector(`[data-wr-ktw-id="${SECTION_ID}"]`);
        if (section) return section;

        section = root.document.createElement('div');
        section.className = 'verticalSection emby-scroller-container jellyseerr-details-section wr-ktw-section';
        section.dataset.wrKtwId = SECTION_ID;
        section.dataset.jellyseerrSection = 'true';

        const title = root.document.createElement('h2');
        title.className = 'sectionTitle sectionTitle-cards focuscontainer-x padded-left';
        title.textContent = 'Recommended for you';

        const scroller = root.document.createElement('div');
        scroller.className = 'padded-top-focusscale padded-bottom-focusscale padded-left emby-scroller';
        scroller.dataset.horizontal = 'true';
        scroller.dataset.centerfocus = 'card';
        scroller.dataset.scrollModeX = 'custom';
        scroller.style.scrollSnapType = 'none';
        scroller.style.touchAction = 'auto';
        scroller.style.overscrollBehaviorX = 'contain';
        scroller.style.overscrollBehaviorY = 'auto';
        scroller.style.webkitOverflowScrolling = 'touch';

        const track = root.document.createElement('div');
        track.className = 'focuscontainer-x itemsContainer scrollSlider animatedScrollX wr-ktw-track';
        track.style.whiteSpace = 'nowrap';
        scroller.appendChild(track);
        section.append(title, scroller);
        section._wrScrollControls = attachScrollButtons(section, scroller);
        container.appendChild(section);
        log('added the recommendations strip to the home screen', { connected: section.isConnected });
        return section;
    }

    function removeRecommendationSection(container) {
        const section = container?.querySelector(`[data-wr-ktw-id="${SECTION_ID}"]`);
        if (!section) return;
        section._wrScrollControls?.disconnect();
        section.remove();
    }

    function getItems(result) {
        const items = read(result, 'items', 'Items');
        return Array.isArray(items) ? items : [];
    }

    function getRecommendations(result) {
        const recommendations = read(result, 'recommendations', 'Recommendations');
        return Array.isArray(recommendations) ? recommendations : [];
    }

    function buildLocalCard(entry) {
        try {
            const card = root.cardBuilder?.buildCard?.(entry.libraryItem, true, 'portrait') || null;
            const imageContainer = card?.querySelector?.('.cardImageContainer');
            const itemId = read(entry.libraryItem, 'id', 'Id');
            if (imageContainer && itemId && !imageContainer.getAttribute?.('data-src')
                && !imageContainer.style?.backgroundImage && typeof root.ApiClient?.getImageUrl === 'function') {
                const imageUrl = root.ApiClient.getImageUrl(itemId, 'Primary', { maxWidth: 420 });
                if (imageUrl) {
                    imageContainer.setAttribute('data-src', imageUrl);
                    imageContainer.style.backgroundImage = `url(${JSON.stringify(imageUrl)})`;
                    imageContainer.classList.remove('defaultCardBackground');
                    for (let index = 1; index <= 5; index++) {
                        imageContainer.classList.remove(`defaultCardBackground${index}`);
                    }
                    imageContainer.querySelector('.cardImageIcon')?.remove();
                }
            }
            return card;
        } catch (error) {
            console.warn('Watch Recommendations: failed to build a library card', error);
            return null;
        }
    }

    function ensureSeerrPoster(card) {
        const imageContainer = card?.querySelector?.('.cardImageContainer');
        const posterUrl = imageContainer?.dataset?.jePoster || imageContainer?.getAttribute?.('data-je-poster');
        if (!posterUrl || !imageContainer?.style || imageContainer.style.backgroundImage) return;

        const escapedUrl = String(posterUrl).replace(/["\\]/g, '\\$&');
        imageContainer.style.backgroundImage = `url("${escapedUrl}")`;
    }

    function insertCardInRankedOrder(track, card, index, cardIndexes) {
        let nextCard = null;
        for (const existingCard of track.children) {
            if (cardIndexes.get(existingCard) > index) {
                nextCard = existingCard;
                break;
            }
        }
        track.insertBefore(card, nextCard);
        cardIndexes.set(card, index);
    }

    async function buildExternalCard(entry, version, userId, container, cardFactory) {
        const jeApi = currentJeApi();
        const getDetails = entry.mediaType === 'movie' ? jeApi?.fetchMovieDetails : jeApi?.fetchTvShowDetails;
        if (!cardFactory || typeof getDetails !== 'function') {
            log('cannot build an external card; JE card factory or details API is unavailable');
            return null;
        }

        try {
            const details = await getDetails.call(jeApi, entry.tmdbId);
            if (!isCurrent(version, userId, container, 'external title details')) return null;
            const cardItem = toJellyseerrCardItem(entry, details);
            const card = cardItem ? cardFactory.create.call(cardFactory.owner, cardItem, true, true) : null;
            ensureSeerrPoster(card);
            return card;
        } catch (error) {
            console.warn('Watch Recommendations: failed to build a Seerr card', error);
            return null;
        }
    }

    async function loadRecommendations(container, userId, force = false) {
        if (!container) {
            logHomeGate('load-container', 'cannot load recommendations because the home container is missing');
            return;
        }
        if (!userId) {
            logHomeGate('load-user', 'cannot load recommendations because no signed-in user is available');
            return;
        }
        if (typeof root.ApiClient?.getJSON !== 'function' || typeof root.ApiClient?.getUrl !== 'function') {
            logHomeGate('api-client', 'cannot load recommendations because Jellyfin ApiClient methods are unavailable');
            return;
        }
        const sameContext = activeContainer === container && activeUserId === userId;
        if (!force && sameContext && lastLoadSucceeded && Date.now() - lastLoadedAt < REFRESH_INTERVAL_MS) {
            const section = container.querySelector(`[data-wr-ktw-id="${SECTION_ID}"]`);
            const track = section?.querySelector('.wr-ktw-track');
            if (!lastLoadIncomplete && (!lastLoadHadCards || track?.childElementCount)) return;
        }
        if (!force && sameContext && Date.now() < retryAfter) return;
        if (activeLoad?.container === container && activeLoad.userId === userId) return;

        if (activeUserId && activeUserId !== userId) {
            requestVersion++;
            removeRecommendationSection(activeContainer);
            lastLoadedAt = 0;
            lastLoadSucceeded = false;
            lastLoadHadCards = false;
            lastLoadIncomplete = false;
            retryAfter = 0;
        }
        activeContainer = container;
        activeUserId = userId;
        lastLoadSucceeded = false;
        retryAfter = 0;
        const version = ++requestVersion;
        activeLoad = { container, userId, version };

        try {
            log('loading recommendations for the active home screen', { limit: MAX_RESULTS });
            const itemsUrl = new URL(root.ApiClient.getUrl('WatchRecommendations/recommendations/items'), root.location.origin);
            itemsUrl.searchParams.set('limit', String(MAX_RESULTS));
            const results = await Promise.allSettled([
                root.ApiClient.getJSON(root.ApiClient.getUrl('WatchRecommendations/recommendations')),
                root.ApiClient.getJSON(itemsUrl.toString())
            ]);
            if (!isCurrent(version, userId, container, 'recommendation API response')) return;

            if (results[0].status === 'rejected') {
                log('recommendations API request failed', describeError(results[0].reason));
            }
            if (results[1].status === 'rejected') {
                log('library items API request failed', describeError(results[1].reason));
            }

            const cache = results[0].status === 'fulfilled' ? results[0].value : null;
            const libraryResult = results[1].status === 'fulfilled' ? results[1].value : null;
            const libraryItems = getItems(libraryResult);
            let recommendations = getRecommendations(cache);
            log('recommendation data received', {
                recommendationCount: recommendations.length,
                libraryItemCount: libraryItems.length,
                recommendationRequest: results[0].status,
                libraryRequest: results[1].status
            });
            if (!cache && libraryItems.length) {
                log('recommendation data is unavailable; using library items as a fallback');
                recommendations = libraryItems.map(libraryItem => ({
                    score: null,
                    item: {
                        id: read(libraryItem, 'id', 'Id'),
                        mediaType: read(libraryItem, 'type', 'Type'),
                        name: read(libraryItem, 'name', 'Name'),
                        providerIds: getProviderIds(libraryItem),
                        isInLibrary: true
                    }
                }));
            }

            const localEntries = buildRecommendationEntries(recommendations, libraryItems, false);
            let immediateLocalCards = 0;
            if (localEntries.length) {
                const localSection = createSection(container);
                const localTrack = localSection.querySelector('.wr-ktw-track');
                localTrack.replaceChildren();
                localEntries.forEach(entry => {
                    const card = buildLocalCard(entry);
                    if (card) {
                        localTrack.appendChild(card);
                        immediateLocalCards++;
                    }
                });
                root.cardBuilder?.registerLazyImagesIn?.(localTrack);
                localSection._wrScrollControls?.update();
                log('rendered in-library recommendations while optional services load', {
                    matchedItems: localEntries.length,
                    cards: immediateLocalCards
                });
            } else {
                log('no in-library recommendations matched the returned Jellyfin items', {
                    recommendationCount: recommendations.length,
                    libraryItemCount: libraryItems.length
                });
            }

            const hasExternal = recommendations.some(result => {
                const item = read(result, 'item', 'Item');
                return item && !read(item, 'isInLibrary', 'IsInLibrary');
            });
            let jeReady = false;
            let jeCardFactory = null;
            const je = root.JellyfinEnhanced;
            const jeApi = currentJeApi();
            if (hasExternal && typeof jeApi?.checkUserStatus === 'function' && typeof jeApi?.requestMedia === 'function') {
                try {
                    log('checking whether JE can show external recommendations');
                    const status = await jeApi.checkUserStatus();
                    if (status?.active === true && status?.userFound === true) {
                        log('JE reports an active linked Seerr user');
                        jeCardFactory = await ensureJellyseerrCardFactory(je);
                        jeReady = !!jeCardFactory;
                    } else {
                        log('JE Seerr is unavailable for this user', {
                            active: status?.active === true,
                            linked: status?.userFound === true
                        });
                    }
                } catch (error) {
                    jeReady = false;
                    log('JE user-status check failed', describeError(error));
                }
            } else if (hasExternal) {
                log('external recommendations cannot be shown because JE APIs are unavailable', {
                    hasUserStatusApi: typeof jeApi?.checkUserStatus === 'function',
                    hasRequestApi: typeof jeApi?.requestMedia === 'function'
                });
            } else {
                log('no off-library recommendations were returned');
            }
            if (!isCurrent(version, userId, container, 'candidate preparation')) return;

            const entries = buildRecommendationEntries(recommendations, libraryItems, jeReady);
            const localEntryCount = entries.filter(entry => entry.isInLibrary).length;
            const externalEntryCount = entries.length - localEntryCount;
            log('recommendations passed eligibility checks', {
                eligibleCount: entries.length,
                inLibraryCount: localEntryCount,
                externalCount: externalEntryCount,
                jeReady
            });
            if (!entries.length) {
                removeRecommendationSection(container);
                log('not adding the recommendations strip because no entries are eligible');
                lastLoadHadCards = false;
                lastLoadIncomplete = false;
                lastLoadSucceeded = true;
                lastLoadedAt = Date.now();
                retryAfter = 0;
                return;
            }

            const section = createSection(container);
            const track = section.querySelector('.wr-ktw-track');
            track.replaceChildren();
            const cardIndexes = new WeakMap();
            const externalEntries = [];
            let renderedLocalCards = 0;
            entries.forEach((entry, index) => {
                if (entry.isInLibrary) {
                    const card = buildLocalCard(entry);
                    if (card) {
                        insertCardInRankedOrder(track, card, index, cardIndexes);
                        renderedLocalCards++;
                    }
                } else {
                    externalEntries.push({ entry, index });
                }
            });
            root.cardBuilder?.registerLazyImagesIn?.(track);

            let nextExternalIndex = 0;
            const workerCount = Math.min(MAX_CONCURRENT_SEERR_LOOKUPS, externalEntries.length);
            await Promise.all(Array.from({ length: workerCount }, async () => {
                while (nextExternalIndex < externalEntries.length) {
                    if (!isCurrent(version, userId, container)) return;
                    const { entry, index } = externalEntries[nextExternalIndex++];
                    const card = await buildExternalCard(entry, version, userId, container, jeCardFactory);
                    if (!isCurrent(version, userId, container)) return;
                    if (card) insertCardInRankedOrder(track, card, index, cardIndexes);
                    section._wrScrollControls?.update();
                }
            }));

            if (!track.childElementCount) removeRecommendationSection(container);
            lastLoadHadCards = track.childElementCount > 0;
            lastLoadIncomplete = track.childElementCount < entries.length;
            lastLoadSucceeded = true;
            lastLoadedAt = Date.now();
            retryAfter = lastLoadIncomplete ? Date.now() + 30 * 1000 : 0;
            log('recommendations strip render finished', {
                eligibleCount: entries.length,
                renderedCount: track.childElementCount,
                inLibraryCards: renderedLocalCards,
                externalCards: track.childElementCount - renderedLocalCards,
                incomplete: lastLoadIncomplete,
                sectionConnected: section.isConnected
            });
        } catch (error) {
            if (!isCurrent(version, userId, container, 'load error')) return;
            retryAfter = Date.now() + 30 * 1000;
            console.warn('Watch Recommendations: failed to load KefinTweaks row', error);
        } finally {
            if (activeLoad?.version === version) {
                activeLoad = null;
                if (!lastLoadSucceeded && retryAfter === 0) lastLoadedAt = 0;
            }
        }
    }

    function findHomeContainer() {
        return root.document.querySelector('.libraryPage:not(.hide) .homeSectionsContainer');
    }

    function syncHomeScreen() {
        const container = findHomeContainer();
        const userId = currentUserId();
        if (!container) {
            logHomeGate('home-container', 'waiting for the active Jellyfin home sections container');
        } else if (!userId) {
            logHomeGate('current-user', 'waiting for an authenticated Jellyfin user');
        } else if (typeof root.cardBuilder?.buildCard !== 'function') {
            logHomeGate('card-builder', 'waiting for KefinTweaks cardBuilder.buildCard');
        } else if (typeof root.ApiClient?.getJSON !== 'function' || typeof root.ApiClient?.getUrl !== 'function') {
            logHomeGate('api-client', 'waiting for Jellyfin ApiClient methods');
        } else {
            if (lastHomeGate) {
                log('home screen prerequisites are available; starting recommendation sync');
                lastHomeGate = null;
            }
            void loadRecommendations(container, userId);
        }

        if ((!container || !userId) && activeUserId && userId !== activeUserId) {
            requestVersion++;
            removeRecommendationSection(activeContainer);
            activeContainer = null;
            activeUserId = null;
            lastLoadedAt = 0;
            lastLoadSucceeded = false;
            lastLoadHadCards = false;
            lastLoadIncomplete = false;
            retryAfter = 0;
            log('cleared the previous recommendations while waiting for the current user');
        }
    }

    function scheduleSync() {
        if (syncTimer) root.clearTimeout(syncTimer);
        syncTimer = root.setTimeout(syncHomeScreen, 300);
    }

    function initialize() {
        if (!root.document.body) {
            logHomeGate('document-body', 'waiting for the Jellyfin page body', { readyState: root.document.readyState });
            if (root.document.readyState === 'loading') {
                root.document.addEventListener('DOMContentLoaded', initialize, { once: true });
            } else {
                root.setTimeout(initialize, 50);
            }
            return;
        }
        log('injector initialized; monitoring Jellyfin home navigation');
        addStyles();
        if (root.MutationObserver) {
            observer = new root.MutationObserver(scheduleSync);
            observer.observe(root.document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        }
        root.setInterval(syncHomeScreen, 2500);
        root.addEventListener('hashchange', scheduleSync);
        root.addEventListener('pageshow', scheduleSync);
        scheduleSync();
    }

    initialize();
})(typeof window !== 'undefined' ? window : globalThis);