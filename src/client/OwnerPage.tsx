import { useCallback, useEffect, useState } from 'react'
import type { AccountEvent, OwnerAccount, OwnerView } from '../shared/account.ts'
import { changeStanding, judge, ownerView } from './account.ts'
import { Sure, day } from './AccountPage.tsx'
import { words } from './words.ts'

/** What waits for a decision, then everyone who has an account. */
export function OwnerPage({ onBack }: { onBack: () => void }) {
  const [view, setView] = useState<OwnerView | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    const next = await ownerView()
    // A page already on the screen is better than an empty one.
    setView((current) => next ?? current ?? null)
  }, [])
  useEffect(() => void load(), [load])

  const act = async (done: Promise<boolean>) => {
    setFailed(!(await done))
    await load()
  }

  const open = (view?.accounts ?? [])
    .flatMap((account) =>
      account.events
        .filter((e) => (e.kind === 'reported' || e.kind === 'removed') && e.verdict === null)
        .map((event) => ({ account, event })),
    )
    .sort((a, b) => b.event.at - a.event.at)

  return (
    <main className="page">
      <h1>{words.owner.title}</h1>
      {failed && (
        <p className="error" role="alert">
          {words.owner.notDone}
        </p>
      )}
      {view === undefined && <p className="aside">{words.owner.loading}</p>}
      {view === null && (
        <>
          <p className="error">{words.owner.failed}</p>
          <button type="button" className="button" onClick={load}>
            {words.home.retry}
          </button>
        </>
      )}
      {view && (
        <>
          <h2>{words.owner.open}</h2>
          {open.length === 0 && <p className="aside">{words.owner.nothing}</p>}
          {open.map(({ account, event }) => (
            <article key={event.id} className="entry">
              <Told account={account} event={event} />
              <div className="row">
                <button type="button" className="button" onClick={() => act(judge(event.id, 'upheld'))}>
                  {words.owner.uphold}
                </button>
                <button type="button" className="button" onClick={() => act(judge(event.id, 'dismissed'))}>
                  {words.owner.dismiss}
                </button>
              </div>
            </article>
          ))}
          <h2>{words.owner.accounts}</h2>
          {view.accounts.map((account) => (
            <Account key={account.id} account={account} act={act} />
          ))}
        </>
      )}
      <button type="button" className="button" onClick={onBack}>
        {words.owner.back}
      </button>
    </main>
  )
}

const who = (account: OwnerAccount) => account.email ?? words.owner.deleted

function Told({ account, event }: { account: OwnerAccount; event: AccountEvent }) {
  const name = event.name ? `${event.name} (${who(account)})` : who(account)
  return (
    <>
      <p>{event.kind === 'removed' ? words.owner.removed(name) : words.owner.reported(name)}</p>
      {event.note && <p className="note">{event.note}</p>}
      <p className="aside">
        {words.owner.by(event.by)} · {day(event.at)}
      </p>
    </>
  )
}

function Account({ account, act }: { account: OwnerAccount; act: (done: Promise<boolean>) => Promise<void> }) {
  const name = who(account)
  const about = [
    words.owner.circles(account.circles),
    account.role === 'owner' && words.owner.owner,
    account.role === 'host' && words.owner.host,
    account.readyToHost && words.owner.ready,
    account.blocked && words.owner.blocked,
  ].filter(Boolean)
  return (
    <article className="entry" aria-label={name}>
      <h3 className="who">{name}</h3>
      <p className="aside">{about.join(' · ')}</p>
      {account.events.length > 0 && (
        <details>
          <summary>{words.owner.record}</summary>
          <ul className="history">
            {account.events.map((event) => (
              <li key={event.id}>
                {words.owner.kinds[event.kind]}
                {event.verdict && `, ${words.owner.verdicts[event.verdict]}`} <small>{day(event.at)}</small>
              </li>
            ))}
          </ul>
        </details>
      )}
      {account.role !== 'owner' && (
        <div className="row">
          {account.role === 'host' ? (
            <Sure
              label={words.owner.dropHost}
              className="button"
              question={words.owner.dropHostSure(name)}
              keep={words.owner.cancel}
              confirm={words.owner.dropHost}
              onConfirm={() => act(changeStanding(account.id, { host: false }))}
            />
          ) : (
            account.email !== null &&
            !account.blocked && (
              <Sure
                label={words.owner.makeHost}
                className="button"
                question={words.owner.makeHostSure(name)}
                keep={words.owner.cancel}
                confirm={words.owner.makeHost}
                onConfirm={() => act(changeStanding(account.id, { host: true }))}
              />
            )
          )}
          <Sure
            label={account.blocked ? words.owner.unblock : words.owner.block}
            className="button"
            question={(account.blocked ? words.owner.unblockSure : words.owner.blockSure)(name)}
            keep={words.owner.cancel}
            confirm={account.blocked ? words.owner.unblock : words.owner.block}
            onConfirm={() => act(changeStanding(account.id, { blocked: !account.blocked }))}
          />
        </div>
      )}
    </article>
  )
}
