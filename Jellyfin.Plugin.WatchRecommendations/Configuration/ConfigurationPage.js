const pluginId = '2e8de290-51e4-4a2d-b148-73f43e48a72a';
const fields = [
  { id: 'similarityWeight', property: 'SimilarityWeight', fallback: 75, scale: 100, min: 0, max: 100 },
  { id: 'ratingWeight', property: 'RatingWeight', fallback: 15, scale: 100, min: 0, max: 100 },
  { id: 'recencyWeight', property: 'RecencyWeight', fallback: 10, scale: 100, min: 0, max: 100 },
  { id: 'inLibraryBoost', property: 'InLibraryBoost', fallback: 3, scale: 100, min: 0, max: 100 },
  { id: 'recentHistoryBoost', property: 'RecentHistoryBoost', fallback: 25, scale: 100, min: 0, max: 100 },
  { id: 'recentHistoryBoostDecayDays', property: 'RecentHistoryBoostDecayDays', fallback: 180, scale: 1, min: 1, max: 3650, integer: true }
];

function boundedValue(value, field) {
  const number = Number(value);
  const bounded = Number.isFinite(number) ? Math.min(field.max, Math.max(field.min, number)) : field.fallback;
  return field.integer ? Math.round(bounded) : bounded;
}

export default class ConfigurationPage {
  constructor(view) {
    const page = view.querySelector('.wr-settings');
    if (!page || page.dataset.initialized === 'true') return;
    page.dataset.initialized = 'true';

    const form = page.querySelector('.wr-settings-form');
    const status = page.querySelector('.wr-settings-status');

    function applyConfiguration(configuration) {
      fields.forEach(field => {
        const camelCaseProperty = field.property[0].toLowerCase() + field.property.slice(1);
        const value = Number(configuration?.[field.property] ?? configuration?.[camelCaseProperty]);
        const displayValue = Number.isFinite(value) ? value * field.scale : field.fallback;
        page.querySelector(`#${field.id}`).value = boundedValue(displayValue, field);
      });
    }

    applyConfiguration({});

    async function loadConfiguration() {
      status.textContent = 'Loading…';
      try {
        const configuration = await ApiClient.getPluginConfiguration(pluginId);
        applyConfiguration(configuration);
        status.textContent = '';
      } catch (error) {
        console.warn('Watch Recommendations: failed to load settings', error);
        status.textContent = 'Could not load settings. Reload the page to try again.';
      }
    }

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      status.textContent = 'Saving…';
      try {
        const configuration = await ApiClient.getPluginConfiguration(pluginId);
        fields.forEach(field => {
          const input = page.querySelector(`#${field.id}`);
          const value = boundedValue(input.value, field);
          input.value = value;
          configuration[field.property] = value / field.scale;
        });
        await ApiClient.updatePluginConfiguration(pluginId, configuration);
        status.textContent = 'Saved. The next scheduled rebuild will use these settings.';
      } catch (error) {
        console.warn('Watch Recommendations: failed to save settings', error);
        status.textContent = 'Could not save settings. Try again.';
      } finally {
        button.disabled = false;
      }
    });

    void loadConfiguration();
  }
}