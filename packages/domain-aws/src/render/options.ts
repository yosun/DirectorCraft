/**
 * Render-only switches (view state, never journaled). `labels: false` hides every text label in the world so a scene can be
 * judged by its shapes alone (the AWSCraft acceptance check). Default is on.
 */
export const renderOptions: { labels: boolean } = { labels: true };
export const setWorldLabels = (on: boolean): void => {
  renderOptions.labels = on;
};
