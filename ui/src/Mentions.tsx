import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { AtSign, ChartNoAxesCombined, Hash, Image, Pencil, StickyNote } from 'lucide-react'
import { AgentIcon } from './AgentIcon'
import { readAvatar } from './avatars'
import { stationName } from './Stations'
import { useEditor } from './editor'
import { Icon } from './controls'
import './mentions.css'

export function useMentions(
  input: RefObject<HTMLTextAreaElement | null>,
  text: string,
  change: (s: string) => void,
  enabled = true,
) {
  const { factory, graph } = useEditor()
  const [cursor, setCursor] = useState(-1)
  const [index, select] = useState(0)
  const id = useId()
  const match = enabled && cursor >= 0 ? text.slice(0, cursor).match(/(?:^|\s)@([^@\n]{0,60})$/) : null
  const query = match?.[1].toLowerCase() ?? ''
  const rows = match
    ? [...graph.nodes].filter(([key, node]) =>
        (stationName(node) + ' ' + key).toLowerCase().includes(query),
      )
    : []
  const selected = Math.min(index, rows.length - 1)
  const caret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (caret.current === null) return
    input.current?.focus()
    input.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  })
  function put(value: string, start: number, end: number) {
    const next = text.slice(0, start) + value + text.slice(end)
    change(next)
    const position = start + value.length
    caret.current = position
    setCursor(value === '@' || value === ' @' ? position : -1)
    select(0)
  }
  function choose(i: number) {
    if (!rows[i]) return
    put('@' + rows[i][0] + ' ', cursor - query.length - 1, cursor)
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (selected < 0 || e.nativeEvent.isComposing) return false
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab'].includes(e.key) || e.shiftKey) return false
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') setCursor(-1)
    else if (e.key === 'Enter' || e.key === 'Tab') choose(selected)
    else {
      const next = (selected + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
      select(next)
      document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' })
    }
    return true
  }
  const button = (
    <Icon
      label="Mention component"
      onClick={() => {
        const el = input.current!
        const start = el.selectionStart
        put(start && !/\s/.test(text[start - 1]) ? ' @' : '@', start, el.selectionEnd)
      }}
    >
      <AtSign />
    </Icon>
  )
  const list =
    selected >= 0 ? (
      <div id={id} className="component-options" role="listbox" aria-label="Diagram components">
        {rows.map(([key, node], i) => {
          const Symbol =
            node.type === 'board'
              ? Hash
              : node.type === 'annotation' && node.annotation.type === 'image'
                ? Image
                : node.type === 'annotation' && node.annotation.type === 'pen'
                  ? Pencil
                  : node.type === 'annotation' && node.annotation.type === 'metric'
                    ? ChartNoAxesCombined
                    : StickyNote
          return (
            <button
              type="button"
              id={id + '-' + i}
              key={key}
              tabIndex={-1}
              role="option"
              aria-selected={i === selected}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              {node.type === 'agent' ? <AgentIcon {...readAvatar(factory, node.agent.id)} /> : <Symbol />}
              <span>{stationName(node)}</span>
              <small>{key}</small>
            </button>
          )
        })}
      </div>
    ) : null
  return {
    key,
    button,
    list,
    fields: {
      'aria-controls': list ? id : undefined,
      'aria-activedescendant': list ? id + '-' + selected : undefined,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        change(e.target.value)
        select(0)
        setCursor(e.target.selectionStart)
      },
      onClick: (e: React.MouseEvent<HTMLTextAreaElement>) => setCursor(e.currentTarget.selectionStart),
      onBlur: () => setCursor(-1),
    },
  }
}
