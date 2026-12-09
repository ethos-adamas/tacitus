import { Component, type ReactNode } from 'react';
import { Button } from './kit/Button';
import Brand from './shell/Brand';

type AppErrorBoundaryProps = {
  children: ReactNode;
};

type AppErrorBoundaryState = {
  failed: boolean;
};

class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state = { failed: false };

  static getDerivedStateFromError = () => ({ failed: true });

  reload = () => location.reload();

  render = () => {
    if (this.state.failed) {
      return (
        <main className="landing">
          <section className="identity-card">
            <Brand />
            <h1>Tacitus non può essere visualizzato.</h1>
            <p>
              Ricarica l’applicazione. I tuoi messaggi non verranno cancellati.
            </p>
            <Button variant="primary" onClick={this.reload}>
              Ricarica
            </Button>
          </section>
        </main>
      );
    }
    return this.props.children;
  };
}

export default AppErrorBoundary;
