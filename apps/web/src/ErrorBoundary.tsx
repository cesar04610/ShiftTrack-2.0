import { Component, type ReactNode } from 'react';

// A failure while drawing a screen would leave everything blank. This keeps the menu and explains
// what to do; what was captured is stored on the device and is not affected.
export default class ErrorBoundary extends Component<
  { children: ReactNode; page?: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(previous: { page?: string }) {
    // Going to another page tries again.
    if (this.state.failed && previous.page !== this.props.page) this.setState({ failed: false });
  }
  render() {
    const content = this.state.failed ? this.notice() : this.props.children;
    // Around the pages of the app it is also their <main>.
    return this.props.page === undefined ? content : <main>{content}</main>;
  }
  notice() {
    return (
      <div className="error" role="alert">
        <p>
          Esta pantalla tuvo un problema y no se pudo mostrar. Lo que ya guardaste no se pierde.
          {this.props.page ? ' Puedes abrir otra opción del menú o intentar de nuevo.' : ''}
        </p>
        <button
          className="secondary"
          onClick={() =>
            this.props.page ? this.setState({ failed: false }) : window.location.reload()
          }
        >
          {this.props.page ? 'Intentar de nuevo' : 'Volver a abrir Mostrador'}
        </button>
      </div>
    );
  }
}
