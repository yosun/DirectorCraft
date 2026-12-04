import { Fragment, useState } from 'react';
import type { Entity } from '@directorcraft/core';
import type { SurfaceApi } from '@directorcraft/surface';
import { STORAGE_CLASSES, STORAGE_CLASS_NAMES, storageCountsOf, type StorageClass } from '../s3Storage';
import { selectMode } from '../world/mode';

export function StorageInventory({ e, api }: { e: Entity; api: SurfaceApi }) {
  const counts = storageCountsOf(e.props);
  const occupied = STORAGE_CLASSES.filter((code) => (counts?.[code] ?? 0) > 0);
  const [source, setSource] = useState<StorageClass>();
  const [destination, setDestination] = useState<StorageClass>();
  const [feedback, setFeedback] = useState('');
  const from = source && occupied.includes(source) ? source : occupied[0];
  const destinations = STORAGE_CLASSES.filter((code) => code !== from);
  const to = destination && destinations.includes(destination) ? destination : destinations[0]!;
  const entries = Object.entries(counts ?? {}).filter(([, count]) => count > 0);
  return (
    <section aria-label="Object storage classes" data-testid="aws-storage-inventory">
      <h4>Object storage classes</h4>
      {!counts ? <p>Inventory not reported.</p> : !entries.length ? <p>0 objects</p> : (
        <dl className="aws-insp-facts">
          {entries.map(([code, count]) => (
            <Fragment key={code}>
              <dt>{STORAGE_CLASSES.includes(code as StorageClass) ? STORAGE_CLASS_NAMES[code as StorageClass] : code}</dt>
              <dd>{count.toLocaleString('en-US')} {count === 1 ? 'object' : 'objects'}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {selectMode(api.view) === 'sandbox' && from && (e.props.lifecycle ?? 'available') === 'available' && (
        <form onSubmit={(event) => {
          event.preventDefault();
          const result = api.dispatch({ capability: 'reclassify-object', entityIds: [e.id], args: { from, to } });
          setFeedback(result.ok ? `Moved one object to ${STORAGE_CLASS_NAMES[to]}.` : result.rejection.reason);
        }}>
          <label>From storage class <select value={from} onChange={(event) => setSource(event.target.value as StorageClass)}>{occupied.map((code) => <option key={code} value={code}>{STORAGE_CLASS_NAMES[code]}</option>)}</select></label>
          <label>To storage class <select value={to} onChange={(event) => setDestination(event.target.value as StorageClass)}>{destinations.map((code) => <option key={code} value={code}>{STORAGE_CLASS_NAMES[code]}</option>)}</select></label>
          <button type="submit" className="dc-btn">Move one simulated object</button>
          <span role="status">{feedback}</span>
        </form>
      )}
    </section>
  );
}
