import { Component, type ErrorInfo, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { NoData } from './no-data';
import { Icon } from './icon/Icon';

interface Props {
  children: ReactNode;
  /** Changing this value clears a caught error (pass the pathname so navigating away recovers). */
  resetKey?: string;
  /** Shown in the heading, e.g. "Polygon Builder". */
  area?: string;
}

interface State {
  error: Error | null;
}

/**
 * Catches render errors below it so one broken screen does not blank the whole app.
 * Place one around the page outlet and one around each large modal.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Render error', this.props.area ?? '', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert">
        <NoData
          icon={<Icon lucide={TriangleAlert} />}
          title={this.props.area ? `${this.props.area} hit a problem` : 'Something went wrong'}
          message="Reload this page to try again. If it keeps happening, tell support what you were doing."
          showAction
          actionText="Reload page"
          onAction={() => window.location.reload()}
        />
      </div>
    );
  }
}
