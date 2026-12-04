import { createRoot } from 'react-dom/client';
import { App } from './App';

/**
 * `?aws-scene` mounts the AWSCraft visual acceptance scene instead of the app (dev server and the e2e build only; the deployed
 * build has neither flag, so the scene is not reachable there).
 */
const SCENES_ENABLED = import.meta.env.DEV || import.meta.env.VITE_DC_FIXTURE === '1';
const root = createRoot(document.getElementById('root')!);
if (SCENES_ENABLED && new URLSearchParams(location.search).has('aws-scene')) {
  void import('@directorcraft/domain-aws').then(({ AwsAcceptanceScene }) => root.render(<AwsAcceptanceScene />));
} else root.render(<App />);
