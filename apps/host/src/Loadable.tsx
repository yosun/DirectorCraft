import { Component, useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Loads a value (a lazy domain core), shows a loading state meanwhile, and a plain error with Retry if the load
 * or the render below it throws. `peek` returns the value synchronously when it is already loaded, so switching
 * back to a loaded domain never flashes the loading state.
 */
export interface LoadableProps<T> {
  readonly id: string;
  readonly label: string;
  readonly load: () => Promise<T>;
  readonly peek: () => T | undefined;
  readonly children: (value: T) => ReactNode;
  /**
   * Last resort when Retry keeps failing (for example a saved journal this build cannot use): export the saved text, then forget it.
   * Start over is disabled until the export has been made, so nothing is lost without a copy.
   */
  readonly startOver?: { readonly exportRaw: () => void; readonly clear: () => void };
}

interface BoundaryProps {
  readonly label: string;
  readonly onRetry: () => void;
  readonly startOver: LoadableProps<unknown>['startOver'];
  readonly children: ReactNode;
}

class Boundary extends Component<BoundaryProps, { error: Error | null; exported: boolean }> {
  override state: { error: Error | null; exported: boolean } = { error: null, exported: false };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  override render() {
    const { error, exported } = this.state;
    const { startOver } = this.props;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="host-error" data-testid="domain-error">
        <p>{this.props.label} could not be loaded: {error.message || 'unknown error'}.</p>
        <p>Your saved work is untouched.</p>
        <button
          data-testid="domain-retry"
          onClick={() => {
            this.setState({ error: null });
            this.props.onRetry();
          }}
        >
          Retry
        </button>
        {startOver && (
          <div data-testid="domain-start-over">
            <p>If Retry keeps failing, the saved data for {this.props.label} may be unreadable. Export it, then start over with a new session. Start over unlocks after the export.</p>
            <button
              data-testid="domain-export-raw"
              onClick={() => {
                startOver.exportRaw();
                this.setState({ exported: true });
              }}
            >
              Export saved data
            </button>
            <button
              data-testid="domain-start-over-confirm"
              disabled={!exported}
              title={exported ? undefined : 'Export the saved data first.'}
              onClick={() => {
                startOver.clear();
                this.setState({ error: null, exported: false });
                this.props.onRetry();
              }}
            >
              Start over
            </button>
          </div>
        )}
      </div>
    );
  }
}

function Inner<T>({ load, peek, label, children }: Pick<LoadableProps<T>, 'load' | 'peek' | 'label' | 'children'>) {
  const [, bump] = useState(0);
  const [failure, setFailure] = useState<Error | null>(null);
  const value = peek();
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (value !== undefined) return;
    let live = true;
    loadRef.current().then(
      () => live && bump((n) => n + 1),
      (e: unknown) => live && setFailure(e instanceof Error ? e : new Error(String(e))),
    );
    return () => {
      live = false;
    };
    // value is undefined only until the first successful load of this id
  }, [value]);
  if (failure) throw failure; // caught by Boundary: one error path for load and render failures
  if (value === undefined) {
    return (
      <div className="host-loading" role="status" data-testid="domain-loading">
        Loading {label}…
      </div>
    );
  }
  return <>{children(value)}</>;
}

export function Loadable<T>(props: LoadableProps<T>) {
  const [attempt, setAttempt] = useState(0);
  return (
    <Boundary key={`${props.id}:${attempt}`} label={props.label} onRetry={() => setAttempt((n) => n + 1)} startOver={props.startOver}>
      <Inner load={props.load} peek={props.peek} label={props.label}>
        {props.children}
      </Inner>
    </Boundary>
  );
}
