/**
 * dsh-ds-optimize — Client 半边。
 *
 * 两个入口：
 *   1. 输入框右侧「工具组」按钮 → 本会话工具集（锁定后不可改）
 *   2. 设置 → DS 优化 → 默认工具集（新会话沿用）
 *
 * 颜色全部用 --dsw-alias-* 主题令牌；不用写死的白/黑，否则换主题就看不见。
 * 弹窗必须 portal 到 document.body：composer 是 docked 的，里面的 fixed 会被裁掉。
 */

window.__ModuleLoader__.load({
  id: 'dsh-ds-optimize',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const portal = (node) => {
      if (node === null || node === undefined) return null
      if (typeof document === 'undefined' || typeof ReactDOM.createPortal !== 'function') return node
      return ReactDOM.createPortal(node, document.body)
    }

    const C = {
      text: 'var(--dsw-alias-label-primary)',
      dim: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      border2: 'var(--dsw-alias-border-l2)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      overlay: 'var(--dsw-alias-bg-overlay)',
      base: 'var(--dsw-alias-bg-base)',
      brand: 'var(--dsw-alias-brand-primary)',
      danger: 'var(--dsw-alias-state-error-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
    }

    const S = {
      btn: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 28,
        padding: '0 10px',
        borderRadius: 8,
        border: '1px solid ' + C.border,
        background: C.layer2,
        color: C.text,
        font: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        transition: 'background .12s ease, border-color .12s ease',
      },
      overlay: { position: 'fixed', inset: 0, zIndex: 9998, background: 'transparent' },
      // 弹窗本身不滚动：头/底固定，只有中间那段滚动。
      // 否则展开一大组（比如 ida 63 个）时，「关闭 / 锁定」会被顶到视口外面点不到。
      pop: {
        position: 'fixed',
        zIndex: 9999,
        width: 420,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        borderRadius: 14,
        border: '1px solid ' + C.border2,
        background: C.layer1,
        boxShadow: '0 18px 48px rgba(0,0,0,.42), 0 2px 8px rgba(0,0,0,.24)',
        color: C.text,
        fontSize: 12,
      },
      popHead: {
        padding: '14px 16px 10px',
        flex: '0 0 auto',
        background: C.layer2,
        borderBottom: '1px solid ' + C.border,
      },
      popBody: { padding: '8px 10px', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden' },
      popFoot: {
        padding: '10px 16px',
        flex: '0 0 auto',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
        background: C.layer2,
        borderTop: '1px solid ' + C.border,
      },
      title: { fontWeight: 600, marginBottom: 4, fontSize: 13 },
      sub: { color: C.dim, marginBottom: 10, fontSize: 11, lineHeight: 1.55 },
      row: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 6px',
        borderRadius: 6,
        cursor: 'pointer',
      },
      name: { flex: 1, fontFamily: 'ui-monospace, monospace', color: C.text },
      count: { color: C.dim, fontSize: 11 },
      tools: {
        margin: '2px 0 8px 26px',
        padding: '6px 8px',
        borderRadius: 6,
        background: C.layer2,
        color: C.dim,
        fontFamily: 'ui-monospace, monospace',
        fontSize: 11,
        lineHeight: 1.6,
        wordBreak: 'break-word',
      },
      footer: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 12 },
      primary: {
        height: 30,
        padding: '0 18px',
        borderRadius: 8,
        border: 'none',
        background: C.brand,
        color: C.base, // 品牌色在暗色主题是浅色，字必须取底色，否则白字白底
        font: 'inherit',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        transition: 'filter .12s ease',
      },
      ghost: {
        height: 30,
        padding: '0 12px',
        borderRadius: 8,
        border: '1px solid ' + C.border,
        background: 'transparent',
        color: C.text,
        font: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
      },
      link: {
        border: 'none',
        background: 'transparent',
        color: C.dim,
        font: 'inherit',
        fontSize: 11,
        cursor: 'pointer',
        padding: '0 2px',
        textDecoration: 'underline',
      },
      err: { color: C.danger, marginTop: 8, fontSize: 11 },
      okText: { color: C.ok, marginTop: 8, fontSize: 11 },
      badge: {
        fontSize: 10,
        padding: '1px 6px',
        borderRadius: 999,
        background: C.layer1,
        color: C.dim,
      },
      toast: {
        position: 'fixed',
        right: 16,
        bottom: 16,
        zIndex: 10000,
        padding: '9px 13px',
        borderRadius: 9,
        border: '1px solid ' + C.border2,
        background: C.overlay,
        color: C.text,
        fontSize: 12,
        boxShadow: '0 12px 40px rgba(0,0,0,.28)',
      },
    }

    async function api(url, init) {
      const res = await fetch(url, init)
      let data = null
      try {
        data = await res.json()
      } catch {
        data = null
      }
      if (!res.ok) {
        const err = new Error(data?.error ?? ('HTTP ' + res.status))
        err.status = res.status
        err.data = data
        throw err
      }
      return data
    }

    function GroupList(props) {
      const { groups, sel, deny, frozen, onToggleGroup, onToggleTool, expanded, onExpand } = props
      const out = []
      for (const g of groups) {
        const groupOn = sel.includes(g.name)
        const kept = (g.tools ?? []).filter((t) => !deny.includes(t)).length
        out.push(h('label', {
          key: 'g-' + g.name,
          className: 'dsopt-row',
          style: { ...S.row, opacity: frozen ? 0.65 : 1 },
        }, [
          h('input', {
            key: 'c',
            type: 'checkbox',
            checked: groupOn,
            disabled: frozen,
            onChange: () => onToggleGroup(g.name),
          }),
          h('span', { key: 'n', style: S.name }, g.label ?? g.name),
          h('span', { key: 'k', style: S.count },
            groupOn && kept !== (g.tools ?? []).length
              ? kept + ' / ' + g.count + ' 个'
              : g.count + ' 个工具'),
          h('button', {
            key: 'x',
            type: 'button',
            style: { ...S.link, minWidth: 26 },
            onClick: (e) => {
              e.preventDefault()
              e.stopPropagation()
              onExpand(g.name)
            },
            title: '展开，可单独关掉组里的某个工具',
          }, expanded.includes(g.name) ? '收起' : '展开'),
        ]))
        if (expanded.includes(g.name)) {
          const tools = g.tools ?? []
          out.push(h('div', { key: 't-' + g.name, style: S.tools }, [
            h('div', { key: 'hd', style: { color: C.dim, marginBottom: 4 } },
              groupOn ? '取消勾选 = 单独关掉这个工具' : '这个组没勾选，整组都会被隐藏'),
            ...tools.map((t) => h('label', {
              key: 't-' + t,
              className: 'dsopt-tool',
              style: { display: 'flex', alignItems: 'center', gap: 6, padding: '1px 4px', borderRadius: 4, cursor: groupOn && !frozen ? 'pointer' : 'default' },
            }, [
              h('input', {
                key: 'i',
                type: 'checkbox',
                checked: groupOn && !deny.includes(t),
                disabled: frozen || !groupOn,
                onChange: () => onToggleTool(t),
              }),
              h('span', { key: 's', style: { color: C.text } }, t),
            ])),
          ]))
        }
      }
      return out
    }

    function ToolsetPicker(props) {
      const sessionId = props.sessionId
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState({ left: 0, bottom: 0, maxH: 520 })
      const [groups, setGroups] = React.useState([])
      const [sel, setSel] = React.useState([])
      const [deny, setDeny] = React.useState([])
      const [expanded, setExpanded] = React.useState([])
      const [locked, setLocked] = React.useState(null)
      const [own, setOwn] = React.useState(null)
      const [stale, setStale] = React.useState([])
      const [loading, setLoading] = React.useState(false)
      const [err, setErr] = React.useState('')
      const [toast, setToast] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const btnRef = React.useRef(null)

      const hasSession = sessionId !== undefined && sessionId !== null && String(sessionId) !== ''

      React.useEffect(() => {
        if (toast === '') return undefined
        const t = setTimeout(() => setToast(''), 5000)
        return () => clearTimeout(t)
      }, [toast])

      // Esc 关弹窗：内容再长也有一个不依赖按钮的退出方式
      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
        globalThis.addEventListener?.('keydown', onKey)
        return () => globalThis.removeEventListener?.('keydown', onKey)
      }, [open])

      const load = React.useCallback(async () => {
        setLoading(true)
        setErr('')
        try {
          const data = await api('/ds-opt/toolset?session=' + encodeURIComponent(String(sessionId ?? '')))
          const gs = data.groups ?? []
          setGroups(gs)
          setLocked(data.locked ?? null)
          setOwn(data.own ?? null)
          setStale(Array.isArray(data.stale) ? data.stale : [])
          // 优先回显本会话自己的锁定；没有就回显「设置里的默认值」；
          // 连默认都没有（从未设置过）才全选。绝不能无条件全选 —— 那会让默认值看起来没生效。
          const shown = data.own ?? data.locked ?? null
          if (shown !== null) {
            setSel(Array.isArray(shown.groups) ? shown.groups : [])
            setDeny(Array.isArray(shown.denyTools) ? shown.denyTools : [])
          } else {
            setSel(gs.map((g) => g.name))
            setDeny([])
          }
          setLoading(false)
        } catch (e) {
          setGroups([])
          setErr(String(e?.message ?? e))
          setLoading(false)
        }
      }, [sessionId])

      const onClick = () => {
        const r = btnRef.current?.getBoundingClientRect?.()
        if (r) {
          const vh = globalThis.innerHeight ?? 800
          const vw = globalThis.innerWidth ?? 1200
          const bottom = Math.max(8, vh - r.top + 8)
          // 只用到按钮上方的可用空间，永远不让弹窗顶出视口
          const maxH = Math.max(220, Math.min(vh - 40, r.top - 20))
          setAnchor({
            left: Math.max(8, Math.min(r.left - 40, vw - 460)),
            bottom,
            maxH,
          })
        }
        setOpen(true)
        setErr('')
        if (!hasSession) {
          setErr('拿不到会话 id，请在会话输入框里再试一次')
          return
        }
        load()
      }

      const toggleGroup = (name) => {
        setSel((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]))
      }
      const toggleTool = (name) => {
        setDeny((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]))
      }
      const toggleExpand = (name) => {
        setExpanded((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]))
      }

      const submit = async () => {
        if (sel.length === 0) {
          setErr('至少留一个组')
          return
        }
        setBusy(true)
        setErr('')
        try {
          const data = await api('/ds-opt/toolset', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, groups: sel, denyTools: deny }),
          })
          setLocked({ groups: sel, denyTools: deny })
          setOwn({ groups: sel, denyTools: deny })
          setBusy(false)
          setOpen(false)
          const dropped = Array.isArray(data.droppedGroups) ? data.droppedGroups : []
          setToast('已应用：' + sel.join(', ')
            + (deny.length > 0 ? '，另关 ' + deny.length + ' 个工具' : '')
            + '（保留 ' + (data.toolCount ?? '?') + ' 个）'
            + (dropped.length > 0 ? '；已忽略不存在的组：' + dropped.join(', ') : ''))
        } catch (e) {
          setErr(String(e?.message ?? e))
          setBusy(false)
        }
      }

      const frozen = false
      const hasApplied = own !== null
      const allSelected = groups.length > 0 && sel.length === groups.length
      const lockedGroups = Array.isArray(locked?.groups) ? locked.groups : []
      const lockedDeny = Array.isArray(locked?.denyTools) ? locked.denyTools : []

      return h(React.Fragment, null, [
        h('button', {
          key: 'btn',
          ref: btnRef,
          type: 'button',
          className: 'dsopt-btn',
          style: S.btn,
          onClick,
          title: '选择本会话启用的工具组（可随时修改）',
        }, '工具组', locked !== null
          ? h('span', { key: 'b', style: S.badge }, lockedGroups.length + ' 组' + (lockedDeny.length > 0 ? ' -' + lockedDeny.length : ''))
          : null),

        open ? portal(h('div', { key: 'ov', style: S.overlay, onClick: () => setOpen(false) })) : null,
        toast !== '' ? portal(h('div', { key: 'toast', style: S.toast }, toast)) : null,
        open ? portal(h('div', {
          key: 'pop',
          className: 'dsopt-pop',
          style: { ...S.pop, left: anchor.left, bottom: anchor.bottom, maxHeight: anchor.maxH },
          onClick: (e) => e.stopPropagation(),
        }, [
          h('div', { key: 'head', style: S.popHead }, [
            h('div', { key: 't', style: S.title }, '本会话工具集'),
            h('div', { key: 's', style: { ...S.sub, marginBottom: 8 } },
              hasApplied
                ? '当前工具集：' + lockedGroups.join(', ') + (lockedDeny.length > 0 ? '（另关 ' + lockedDeny.length + ' 个）' : '') + '。可随时修改。'
                : '勾选 = 本会话「保留」这些组，没勾的组工具会被隐藏。点「展开」可单独关掉组里某个工具。默认值在「设置 → DS 优化」里改。'),
            hasApplied ? h('div', { key: 'cache', style: { color: C.dim, fontSize: 11, lineHeight: 1.5, marginBottom: 6, padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.layer2 } },
              '⚠ 修改工具集会改变工具声明，使本会话已缓存的 KV 前缀失效，下一次请求需重算（更慢、首字更迟）。尚未开始的新会话不受影响。') : null,
            stale.length > 0
              ? h('div', { key: 'stale', style: { color: C.dim, fontSize: 11, marginBottom: 6 } },
                '这些组已不存在（插件/MCP 断开），已自动忽略：' + stale.join(', '))
              : null,
            h('div', { key: 'bar', style: { display: 'flex', gap: 10 } }, [
              h('button', {
                key: 'all',
                type: 'button',
                style: S.link,
                onClick: () => { setSel(allSelected ? [] : groups.map((g) => g.name)); setDeny([]) },
                disabled: frozen,
              }, allSelected ? '全不选' : '全选'),
              h('button', {
                key: 'none',
                type: 'button',
                style: S.link,
                onClick: () => { setSel([]); setDeny([]) },
                disabled: frozen,
              }, '清空'),
              deny.length > 0
                ? h('button', {
                  key: 'bd',
                  type: 'button',
                  style: S.link,
                  onClick: () => setDeny([]),
                  disabled: frozen,
                }, '恢复单独关掉的 ' + deny.length + ' 个')
                : null,
            ]),
          ]),
          h('div', { key: 'body', className: 'dsopt-body', style: S.popBody }, [
            loading ? h('div', { key: 'l', style: S.sub }, '读取中…') : null,
            h(GroupList, {
              key: 'groups',
              groups,
              sel,
              deny,
              frozen,
              onToggleGroup: toggleGroup,
              onToggleTool: toggleTool,
              expanded,
              onExpand: toggleExpand,
            }),
            err !== '' ? h('div', { key: 'e', style: S.err }, err) : null,
          ]),
          h('div', { key: 'f', style: S.popFoot }, [
            h('button', { key: 'c', type: 'button', style: S.ghost, onClick: () => setOpen(false) }, '关闭'),
            !frozen
              ? h('button', {
                key: 'ok',
                type: 'button',
                className: 'dsopt-primary',
                style: { ...S.primary, opacity: busy ? 0.6 : 1 },
                disabled: busy,
                onClick: submit,
              }, busy ? '应用中…' : '应用')
              : null,
          ]),
        ])) : null,
      ])
    }

    const SECTION_HEAD = { fontSize: 13, fontWeight: 600, marginBottom: 2 }
    const SECTION_DESC = { color: C.dim, fontSize: 11, lineHeight: 1.6, marginBottom: 8 }
    const SECTION_BOX = {
      border: '1px solid ' + C.border,
      borderRadius: 10,
      padding: '12px 14px',
      background: C.layer1,
    }
    const FIELD = {
      width: 72,
      height: 26,
      padding: '0 8px',
      borderRadius: 6,
      border: '1px solid ' + C.border2,
      background: C.layer2,
      color: C.text,
      font: 'inherit',
      fontSize: 12,
    }

    function Section(props) {
      return h('div', { style: SECTION_BOX }, [
        h('div', { key: 'h', style: SECTION_HEAD }, props.title),
        props.desc !== undefined ? h('div', { key: 'd', style: SECTION_DESC }, props.desc) : null,
        h('div', { key: 'b' }, props.children),
      ])
    }

    function Switch(props) {
      return h('label', {
        style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', cursor: 'pointer' },
      }, [
        h('input', {
          key: 'c',
          type: 'checkbox',
          checked: props.checked === true,
          onChange: (e) => props.onChange(e.target.checked),
        }),
        h('span', { key: 't', style: { flex: 1, color: C.text } }, props.label),
      ])
    }

    function NumberRow(props) {
      return h('label', {
        style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', cursor: 'pointer' },
      }, [
        h('span', { key: 't', style: { flex: 1, color: C.text } }, props.label),
        h('input', {
          key: 'i',
          type: 'number',
          min: props.min ?? 1,
          max: props.max ?? 999,
          value: props.value,
          style: FIELD,
          onChange: (e) => props.onChange(Number(e.target.value)),
        }),
        h('span', { key: 'u', style: { color: C.dim, fontSize: 11 } }, props.unit ?? ''),
      ])
    }

    function SettingsPanel() {
      const [groups, setGroups] = React.useState([])
      const [sel, setSel] = React.useState([])
      const [deny, setDeny] = React.useState([])
      const [expanded, setExpanded] = React.useState([])
      const [cfg, setCfg] = React.useState(null)
      // 只有用户真的动过工具集才回写默认值：否则「保存设置」里改个开关，
      // 会顺手把默认工具集覆盖成当时勾选的样子。
      const [groupsDirty, setGroupsDirty] = React.useState(false)
      const [cfgDirty, setCfgDirty] = React.useState(false)
      const [stale, setStale] = React.useState([])
      const [writable, setWritable] = React.useState(true)
      const [loading, setLoading] = React.useState(true)
      const [msg, setMsg] = React.useState('')
      const [err, setErr] = React.useState('')
      const [busy, setBusy] = React.useState(false)

      const load = React.useCallback(() => {
        setLoading(true)
        api('/ds-opt/settings')
          .then((data) => {
            const gs = data.groups ?? []
            setGroups(gs)
            if (data.default !== null && data.default !== undefined) {
              setSel(Array.isArray(data.default.groups) ? data.default.groups : [])
              setDeny(Array.isArray(data.default.denyTools) ? data.default.denyTools : [])
            } else {
              setSel(gs.map((g) => g.name))
              setDeny([])
            }
            setCfg(data.plugin ?? null)
            setStale(Array.isArray(data.stale) ? data.stale : [])
            setWritable(data.pluginWritable !== false)
            setLoading(false)
          })
          .catch((e) => {
            setErr(String(e?.message ?? e))
            setLoading(false)
          })
      }, [])

      React.useEffect(() => { load() }, [load])

      const toggle = (name) => {
        setGroupsDirty(true)
        setSel((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]))
      }
      const toggleTool = (name) => {
        setGroupsDirty(true)
        setDeny((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]))
      }
      const toggleExpand = (name) => setExpanded((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]))
      const set = (k, v) => { setCfgDirty(true); setCfg((cur) => ({ ...(cur ?? {}), [k]: v })) }

      const save = async () => {
        if (sel.length === 0) {
          setErr('工具集至少留一个组')
          return
        }
        setBusy(true)
        setErr('')
        setMsg('')
        try {
          const res = await api('/ds-opt/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              ...(groupsDirty ? { groups: sel, denyTools: deny } : {}),
              ...(cfgDirty ? { plugin: cfg } : {}),
            }),
          })
          if (res?.reloading) {
            setMsg('已保存，插件正在热重载…')
            setTimeout(() => { setMsg('已生效。'); setBusy(false); setCfgDirty(false); load() }, 1200)
            return
          }
          setMsg(groupsDirty ? '已保存（含默认工具集）。' : '已保存。')
          setGroupsDirty(false)
          setCfgDirty(false)
        } catch (e) {
          setErr(String(e?.message ?? e))
        }
        setBusy(false)
      }

      const total = groups.reduce((n, g) => n + (g.count ?? 0), 0)
      const selectedTools = new Set(groups.filter((g) => sel.includes(g.name)).flatMap((g) => g.tools ?? []))
      const kept = selectedTools.size - deny.filter((t) => selectedTools.has(t)).length

      if (loading || cfg === null) {
        return h('div', { style: { color: C.dim, fontSize: 13 } }, '读取中…')
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, color: C.text, fontSize: 13, maxWidth: 760 } }, [

        h(Section, { key: 's0', title: '开局分级', desc: '在系统提示词里加一段 A0–A3 × L0–L3 的判定规则：先判断你要多少、任务多大，再决定动不动手、要不要开子代理。关掉后模型不会再被要求先分级。' },
          h(Switch, { checked: cfg.triagePrompt, label: '启用开局分级提示词', onChange: (v) => set('triagePrompt', v) })),

        h(Section, { key: 's1', title: '进度闸门', desc: '模型连续若干步只调工具、一句话不说时，自动注入一段进度快照：当前 todo 清单 + 最近一条用户要求 + 走到了第几步。它只是补充状态，不会干预回合结束。' }, [
          h(Switch, { key: 'a', checked: cfg.progressGate, label: '启用进度闸门', onChange: (v) => set('progressGate', v) }),
          h(NumberRow, { key: 'b', label: '连续多少步没说话就注入进度', value: cfg.progressSteps, min: 2, max: 100, unit: '步', onChange: (v) => set('progressSteps', v) }),
          h(NumberRow, { key: 'c', label: '每轮最多提醒', value: cfg.progressMaxPerTurn, min: 1, max: 20, unit: '次', onChange: (v) => set('progressMaxPerTurn', v) }),
        ]),

        h(Section, { key: 'slang', title: '思考语言', desc: '检测到模型用英文推理（拉丁字母占比超过阈值）时，用消息投影把它历史里的推理改写成中文自述——改的是「模型看到的自己想过什么」，不动事件日志，也不伪造消息。Anthropic 一类签名线路自动跳过。' }, [
          h(Switch, { key: 'a', checked: cfg.reasoningLangGuard, label: '英文推理时自动要求中文', onChange: (v) => set('reasoningLangGuard', v) }),
          h(Switch, {
            key: 'c',
            checked: cfg.reasoningLangStructured === true,
            label: '改用结构化推理要求（①结论 ②依据 ③验证）',
            onChange: (v) => set('reasoningLangStructured', v),
          }),
          h(Switch, {
            key: 'e',
            checked: cfg.reasoningSeed === true,
            label: '构造思维链：请求最前面插入几段只带思考的示范（按线路自动选承载）',
            onChange: (v) => set('reasoningSeed', v),
          }),
          h(Switch, {
            key: 'f',
            checked: cfg.reasoningRewrite === true,
            label: '请求层精简：删填充行、去加粗、收敛碎行（只改模型看到的推理）',
            onChange: (v) => set('reasoningRewrite', v),
          }),
          h(Switch, {
            key: 'g',
            checked: cfg.reasoningJunkTest === true,
            label: '测试：把前 5 步推理替换成 300 个无意义词',
            onChange: (v) => set('reasoningJunkTest', v),
          }),
          h(Switch, {
            key: 'h',
            checked: cfg.reasoningSysHint === true,
            label: '系统提示：要求用中文写推理（权重最高）',
            onChange: (v) => set('reasoningSysHint', v),
          }),
          h(Switch, {
            key: 'j',
            checked: cfg.reasoningHint === true,
            label: '首轮思考提示：回答前追加一条中文要求（user 消息，不改推理通道）',
            onChange: (v) => set('reasoningHint', v),
          }),
          h(Switch, {
            key: 'k',
            checked: cfg.reasoningKickoff === true,
            label: '首轮空注入：结束后替换首轮推理并自动开第二轮（实验）',
            onChange: (v) => set('reasoningKickoff', v),
          }),
          h(NumberRow, {
            key: 'b',
            label: '英文占比超过就触发',
            value: Math.round((Number(cfg.reasoningLangThreshold) || 0.8) * 100),
            min: 50,
            max: 95,
            unit: '%',
            onChange: (v) => set('reasoningLangThreshold', v / 100),
          }),
        ]),

        h(Section, { key: 'sprune', title: '思维链裁剪', desc: '长会话里推理会退化成「好。做。」这类填充循环。裁剪用消息投影删掉重复填充行，改的是模型看到的派生内容，不动事件日志；代码块、路径、标识符一律不碰。' }, [
          h(Switch, { key: 'a', checked: cfg.reasoningPruneAuto, label: '新推理提交时自动裁剪', onChange: (v) => set('reasoningPruneAuto', v) }),
          h(NumberRow, {
            key: 'b',
            label: '至少删掉这么多字才动手',
            value: cfg.reasoningPruneAutoMinChars,
            min: 20,
            max: 2000,
            unit: '字',
            onChange: (v) => set('reasoningPruneAutoMinChars', v),
          }),
          h(Switch, { key: 'c', checked: cfg.reasoningPrune, label: '启用 /prune-reasoning 命令（手动清理旧回合）', onChange: (v) => set('reasoningPrune', v) }),
          h(NumberRow, {
            key: 'd',
            label: '手动清理时保留最近回合',
            value: cfg.reasoningPruneKeepTurns,
            min: 0,
            max: 20,
            unit: '回合',
            onChange: (v) => set('reasoningPruneKeepTurns', v),
          }),
        ]),

        h(Section, { key: 's3', title: '代码导航工具', desc: '注册 list_funcs（列出文件里所有函数、行数、范围）。读大文件前先拿目录，再用 read 精读目标区间，比整篇读省很多。' }, [
          h(Switch, { key: 'a', checked: cfg.codeNavTools, label: '启用 list_funcs', onChange: (v) => set('codeNavTools', v) }),
        ]),

        h(Section, { key: 's4', title: '默认工具集', desc: '新建会话默认保留哪些工具组。已经开过的会话不受影响；本会话里点过「工具组」锁定的，也不会被这里改掉。' }, [
          h('div', { key: 'st', style: { color: C.dim, fontSize: 12, marginBottom: 6 } },
            '全局可限制工具 ' + total + ' 个，当前保留 ' + kept + ' 个，隐藏 ' + (total - kept) + ' 个。'
            + (total - kept === 0 ? '（全部保留 = 等于不限制，看起来就像"没生效"）' : '')),
          h('div', { key: 'bar', style: { display: 'flex', gap: 10, marginBottom: 4 } }, [
            h('button', {
              key: 'all',
              type: 'button',
              style: S.link,
              onClick: () => { setGroupsDirty(true); setSel(sel.length === groups.length ? [] : groups.map((g) => g.name)); setDeny([]) },
            }, sel.length === groups.length ? '全不选' : '全选'),
            h('button', { key: 'none', type: 'button', style: S.link, onClick: () => { setGroupsDirty(true); setSel([]); setDeny([]) } }, '清空'),
          ]),
          h(GroupList, { key: 'g', groups, sel, deny, frozen: false, onToggleGroup: toggle, onToggleTool: toggleTool, expanded, onExpand: toggleExpand }),
        ]),

        writable ? null : h('div', { key: 'nw', style: { color: C.dim, fontSize: 11 } }, '注意：configEditor 不可用，本次只能保存工具集默认值，上面的开关改不动。'),
        err !== '' ? h('div', { key: 'e', style: S.err }, err) : null,
        msg !== '' ? h('div', { key: 'm', style: S.okText }, msg) : null,
        h('div', { key: 'f', style: { display: 'flex', justifyContent: 'flex-end', marginTop: 2 } },
          h('button', {
            key: 'save',
            type: 'button',
            className: 'dsopt-primary',
            style: { ...S.primary, opacity: busy ? 0.6 : 1 },
            disabled: busy,
            onClick: save,
          }, busy ? '保存中…' : '保存设置')),
      ])
    }

    const CSS = [
      '.dsopt-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsopt-tool:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsopt-pop input[type=checkbox]{accent-color:var(--dsw-alias-brand-primary);width:14px;height:14px;cursor:inherit}',
      '.dsopt-body::-webkit-scrollbar{width:8px}',
      '.dsopt-body::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:4px}',
      '.dsopt-body::-webkit-scrollbar-track{background:transparent}',
      '.dsopt-btn:hover{background:var(--dsw-alias-bg-layer-1)}',
      '.dsopt-primary:hover{filter:brightness(1.08)}',
    ].join('')

    function ensureStyles() {
      if (typeof document === 'undefined') return
      if (document.getElementById('ds-opt-style') !== null) return
      const el = document.createElement('style')
      el.id = 'ds-opt-style'
      el.textContent = CSS
      document.head.appendChild(el)
    }


    // ── 思维链显示：显示「模型下一轮真正看到的版本」 ──
    // 改写 → 直接显示中文自述；裁剪 → 被删的行加删除线（原文仍在，只是划掉）。
    // 数据来自本插件内存日志 /ds-opt/rewrites，只在有记录时才替换显示。
    const rewriteCache = new Map()

    async function loadRewrites(sessionId) {
      const hit = rewriteCache.get(sessionId)
      if (hit !== undefined && Date.now() - hit.at < 3000) return hit.items
      const r = await fetch('/ds-opt/rewrites?session=' + encodeURIComponent(sessionId), { headers: { accept: 'application/json' } })
      if (!r.ok) throw new Error(String(r.status))
      const body = await r.json()
      const items = Array.isArray(body.items) ? body.items : []
      rewriteCache.set(sessionId, { at: Date.now(), items })
      return items
    }

    function findRewrite(items, text) {
      if (typeof text !== 'string' || text === '') return null
      for (const it of items) {
        if (it === null || typeof it !== 'object' || typeof it.origHead !== 'string') continue
        const head = text.slice(0, it.origHead.length)
        if (head !== it.origHead) continue
        if (typeof it.origLen === 'number' && Math.abs(it.origLen - text.length) > 8) continue
        return it
      }
      return null
    }

    /** 会话视图「请求」：列表 + 逐条消息（历史 + 本轮新增）。 */
    function RequestView(props) {
      const sessionId = props?.dsoptSessionId ?? ''
      const [items, setItems] = React.useState([])
      const [status, setStatus] = React.useState('加载中…')
      const [openIdx, setOpenIdx] = React.useState(0)
      const refresh = () => {
        void (async () => {
          try {
            const res = await fetch('/ds-opt/requests?session=' + encodeURIComponent(sessionId))
            if (!res.ok) { setStatus('HTTP ' + res.status); return }
            const data = await res.json()
            const list = Array.isArray(data.items) ? data.items : []
            setItems(list)
            setStatus('共 ' + list.length + ' 条请求')
          } catch (e) { setStatus('失败：' + String(e?.message ?? e).slice(0, 60)) }
        })()
      }
      React.useEffect(() => { refresh() }, [sessionId])
      const rows = items.slice().reverse()
      const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 16px', fontSize: 13, overflow: 'auto', height: '100%' } }, [
        h('div', { key: 'bar', style: { display: 'flex', gap: 10, alignItems: 'center', flex: '0 0 auto' } }, [
          h('button', { key: 'b', onClick: refresh }, '刷新'),
          h('span', { key: 't', style: { opacity: 0.7 } }, status),
          h('span', { key: 'h', style: { opacity: 0.5 } }, '（每条请求 = 历史 + 本轮新增）'),
        ]),
        h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 auto', overflow: 'auto' } },
          rows.length === 0
            ? [h('div', { key: 'e', style: { opacity: 0.6 } }, '还没有记录。发一条消息后点刷新。')]
            : rows.map((it, i) => {
                const opened = (openIdx ?? 0) === i
                return h('div', { key: 'req' + i, style: { border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8 } }, [
                  h('div', {
                    key: 'hd',
                    onClick: () => setOpenIdx(opened ? -1 : i),
                    style: { display: 'flex', gap: 10, alignItems: 'center', padding: '6px 10px', cursor: 'pointer', background: 'rgba(127,127,127,0.08)' },
                  }, [
                    h('span', { key: 'c', style: { opacity: 0.55 } }, opened ? '▾' : '▸'),
                    h('span', { key: 't', style: mono }, new Date(it.at).toLocaleTimeString()),
                    h('span', { key: 's', style: { opacity: 0.7 } }, 'turn ' + it.turn + ' · step ' + it.step),
                    h('span', { key: 'n', style: { opacity: 0.7 } }, String(it.count) + ' 条（新增 ' + String(it.deltaCount ?? '?') + '）'),
                  ]),
                  opened ? h('div', { key: 'body', style: { padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 } },
                    (it.messages ?? []).map((m, j) => {
                      const isCtx = m.source && m.source !== 'user'
                      const tag = m.role + (m.source ? '/' + m.source : '')
                      const color = m.role === 'assistant' ? 'rgba(120,180,255,0.95)' : (isCtx ? 'rgba(127,127,127,0.9)' : 'rgba(160,220,160,0.95)')
                      return h('div', { key: 'm' + j, style: { borderLeft: '3px solid ' + color, paddingLeft: 8 } }, [
                        h('div', { key: 'tag', style: { ...mono, color, marginBottom: 2 } }, tag + '  [' + (m.blocks ?? []).join(',') + ']' + (m.from === 'delta' ? ' · 新增' : '')),
                        h('div', {
                          key: 'tx',
                          style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 140, overflow: 'auto', opacity: isCtx ? 0.65 : 1 },
                        }, m.preview || ''),
                      ])
                    }),
                  ) : null,
                ])
              })),
      ])
    }

    function ReasoningBody(props) {
      const { text, running, renderFactorySlot } = props
      const sessionId = props.dsOptSessionId
      const [mark, setMark] = React.useState(null)
      React.useEffect(() => {
        if (running === true || typeof sessionId !== 'string' || sessionId === '') return undefined
        let alive = true
        let tries = 0
        let timer = null
        const tick = () => {
          loadRewrites(sessionId)
            .then((items) => {
              if (!alive) return
              const hit = findRewrite(items, text)
              if (hit !== null) { setMark(hit); return }
              tries += 1
              if (tries < 6) timer = setTimeout(tick, 800)
            })
            .catch(() => { /* 拿不到就按原文显示 */ })
        }
        tick()
        return () => { alive = false; if (timer !== null) clearTimeout(timer) }
      }, [sessionId, text, running])

      const renderPlain = (value) => (typeof renderFactorySlot === 'function'
        ? renderFactorySlot('conversation.chat.reasoning.content', { text: value, running })
        : h('div', { style: { whiteSpace: 'pre-wrap' } }, value))

      if (mark === null || running === true) return renderPlain(text)
      // 全部走原生渲染：只拼文本，不加包裹、不加样式。
      if (mark.kind === 'junk' && typeof mark.display === 'string') {
        return renderPlain(mark.display)
      }
      if (typeof mark.display === 'string' && mark.display !== '') {
        return renderPlain(text + '\n\n' + mark.display)
      }
      if (Array.isArray(mark.segments) && mark.segments.length > 0) {
        // 这个渲染器不解析 ~~ 删除线（会原样显示两个波浪号），改用删除符号标记。
        const marked = mark.segments.map((seg) => (seg && seg.deleted === true
          ? '⊘ ' + seg.text
          : (seg && seg.text ? seg.text : ''))).join('\n')
        return renderPlain(marked)
      }
      return renderPlain(text)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureStyles()

        // 思维链显示：显示模型下一轮真正看到的版本（改写 → 中文自述；裁剪 → 删除线）。

        ctx.slots.inject('conversation.chat.reasoning.body', () => ctx.slots.register({
          name: 'conversation.chat.reasoning.body',
          inject: (sessionId) => ({ dsOptSessionId: sessionId }),
        }, ReasoningBody))
        // 输入框右侧：任何会话（含新会话 hero 态）都看得到。
        // 会话视图：多加一个「请求」页签，展示每条实际请求。
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'ds-opt-requests',
          order: 60,
          label: '请求',
          inject: (sessionId) => ({ dsoptSessionId: sessionId }),
        }, RequestView))

        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'ds-opt-toolset',
          order: 6,
        }, ToolsetPicker))

        // 设置页：默认工具集。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'ds-opt',
          order: 60,
          label: 'DS 优化',
        }, SettingsPanel))
      },
    }
  },
})
