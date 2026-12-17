import { statusText } from './api'

export function TaskStatus({ status }: { status: keyof typeof statusText }) {
  return <span className={'status ' + status}>{statusText[status]}</span>
}
