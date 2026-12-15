import { Check, Pipette } from 'lucide-react'
import { colors, defaultAvatar, faces, type Avatar, type Face } from './avatars'

function eyes(icon: Face) {
  const [x, y, gap, height] =
    icon === 'shift'
      ? [7.5, 14, 6, 2]
      : icon === 'pip'
        ? [8.3, 10, 6.5, 3]
        : icon === 'tuck'
          ? [6, 9.5, 6.5, 3]
          : [7.3, 12, 6.5, 3]
  const eye = (left: number) => `M${left} ${y}a1.5 1.5 0 0 1 3 0v${height}a1.5 1.5 0 0 1 -3 0Z`
  return eye(x) + eye(x + gap)
}

// Keep dark custom colors legible against both the sidebar and the canvas.
function needsOutline(color: string) {
  const channel = (i: number) => parseInt(color.slice(i, i + 2), 16)
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) < 125
}

export function AgentIcon({ icon, color }: { icon: Face; color?: string }) {
  const angle = icon === 'pip' ? -11 : icon === 'tuck' ? 8 : 0
  return (
    <svg
      className="agent-icon"
      data-face={icon}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="currentColor"
      style={{ color, stroke: color && needsOutline(color) ? 'var(--ink)' : 'none', strokeWidth: 0.85 }}
    >
      <path fillRule="evenodd" transform={`rotate(${angle} 12 12)`} d={faces[icon] + eyes(icon)} />
    </svg>
  )
}
export function Shift() {
  return <AgentIcon icon="shift" />
}

export function AvatarPicker({ value, onChange }: { value: Avatar; onChange: (avatar: Avatar) => void }) {
  const custom = !Object.values(colors).includes(value.color)
  return (
    <div className="avatar-picker">
      <div className="avatar-heading">
        Appearance
        <button
          type="button"
          disabled={value.icon === defaultAvatar.icon && value.color === defaultAvatar.color}
          onClick={() => onChange(defaultAvatar)}
        >
          Reset appearance
        </button>
      </div>
      <div role="group" aria-label="Agent icon">
        {(Object.keys(faces) as Face[]).map((icon) => {
          const name = icon[0].toUpperCase() + icon.slice(1)
          return (
            <button
              type="button"
              key={icon}
              title={name}
              aria-label={name}
              aria-pressed={icon === value.icon}
              onClick={() => onChange({ ...value, icon })}
            >
              <AgentIcon icon={icon} color={value.color} />
            </button>
          )
        })}
      </div>
      <div role="group" aria-label="Agent color">
        {Object.entries(colors).map(([name, color]) => (
          <button
            type="button"
            key={name}
            title={name}
            aria-label={name}
            aria-pressed={value.color === color}
            onClick={() => onChange({ ...value, color })}
          >
            <span style={{ backgroundColor: color }}>
              {value.color === color && <Check size={14} strokeWidth={3} />}
            </span>
          </button>
        ))}
        <label title="Custom color" style={custom ? { backgroundColor: value.color } : undefined}>
          <Pipette size={16} />
          <input
            type="color"
            aria-label="Custom color"
            value={value.color}
            onChange={(e) => onChange({ ...value, color: e.target.value })}
          />
        </label>
      </div>
    </div>
  )
}
