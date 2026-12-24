import React, { useRef, useEffect } from 'react'
import { Monitor, Globe, Smartphone, Braces, Files, X } from 'lucide-react'
import { people, states } from '../model.mjs'
const icons = new Map([
  ['桌面端', [Monitor, 'sky']],
  ['网页端', [Globe, 'grape']],
  ['移动端', [Smartphone, 'mint']],
  ['开放接口', [Braces, 'peach']],
])
export function Bench({ name }) {
  const [Icon, tone] = icons.get(name) ?? [Files, 'sky']
  return (
    <span className="bench">
      <span className={'square ' + tone}>
        <Icon size={17} />
      </span>
      {name}
    </span>
  )
}
export function State({ name }) {
  return (
    <span className={'state ' + name}>
      <i />
      {states[name]}
    </span>
  )
}
export function Avatar({ user }) {
  return (
    <span className={'avatar a' + (user % 4)}>
      {people[user].startsWith('成员') ? people[user].slice(-1) : people[user][0]}
    </span>
  )
}
export function Owner({ user }) {
  return user === null ? (
    <span className="muted">未领取</span>
  ) : (
    <span className="owner">
      <Avatar user={user} />
      {people[user]}
    </span>
  )
}
export function Modal({ title, children, close }) {
  const ref = useRef()
  useEffect(() => {
    ref.current.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section className="modal">
        <div className="between">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  )
}
