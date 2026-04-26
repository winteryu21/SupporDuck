import { Component, type ErrorInfo, type ReactNode } from 'react'
import styles from './ErrorBoundary.module.css'

type Props = {
  children: ReactNode
}

type State = {
  hasError: boolean
  errorMessage: string
}

/**
 * Catches unhandled errors in the component tree and displays
 * a fallback UI instead of crashing the entire app.
 */
export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, errorMessage: '' }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error.message }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className={styles.container}>
          <span className={styles.icon}>⚠️</span>
          <h2 className={styles.title}>Something went wrong</h2>
          <p className={styles.message}>{this.state.errorMessage}</p>
          <button className={styles.retryBtn} onClick={this.handleReset} type="button">
            Try again
          </button>
        </div>
      )
    }

    return this.props.children
  }
}
