import { useState, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ReferenceClaim, ReferenceNews, ReferencePerson, ReferencePlace, ReferenceProfile, ReferenceQuest, ReferenceStatus, ReferenceThing } from '../../../shared/reference.ts'
import { useReference } from '../use-reference.ts'
import { editMemory, forgetMemory } from '../reference-api.ts'
import { Button } from '../../ui/Button.tsx'
import { Input } from '../../ui/Input.tsx'
import type {} from '../slot-contract.ts'
import { Page, type Shown } from './Page.tsx'
import css from './Page.module.css'

export type SectionProps = PropsRuntime<'roleplay.reference.section'> & PropsLocale<'roleplay.reference'>

const unit = (count: number): string => (count === 1 ? '' : ` ×${count}`)

/** Every tracked value the player may read, one block for each subject that has any. */
export function StatusPage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'status', visible)
  return (
    <Page<ReferenceStatus> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noStatus')}>
      {groups => (
        <>
          <p className={css.meta}>{t('statusHint')}</p>
          {groups.map(group => (
            <Block key={`${group.subject}-${group.key ?? ''}-${group.here === true ? 'here' : ''}`} title={group.name ?? t('statusWorld')}>
              <div className={css.head}>
                {group.subject === 'player' && <span className={css.tag}>{t('statusYou')}</span>}
                {group.subject !== 'player' && group.here === true && <span className={css.tag}>{t('here')}</span>}
              </div>
              <ul className={css.list}>{group.values.map(value => <li key={value.name} className={css.text}>{value.name}: {value.value}</li>)}</ul>
            </Block>
          ))}
        </>
      )}
    </Page>
  )
}

export function PeoplePage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'people', visible)
  const [open, setOpen] = useState<string>()
  return (
    <Page<ReferencePerson> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noPeople')}>
      {people => (
        <ul className={css.list}>
          {people.map(person => (
            <li key={person.key} className={css.entry}>
              <div className={css.head}>
                <button type="button" className={css.link} aria-expanded={open === person.key} onClick={() => { setOpen(open === person.key ? undefined : person.key) }}>{person.name}</button>
                {person.label !== undefined && <span className={css.sub}>{person.label}</span>}
                {person.here && <span className={css.tag}>{t('here')}</span>}
              </div>
              {person.publicState !== '' && <p className={css.text}>{person.publicState}</p>}
              {person.summary !== undefined && person.summary !== '' && <p className={css.meta}>{person.summary}</p>}
              {open === person.key && <div className={css.opened}><Observed t={t} sessionId={sessionId} character={person.key} /></div>}
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}

export function PlacesPage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'places', visible)
  return (
    <Page<ReferencePlace> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noPlaces')}>
      {places => (
        <ul className={css.list}>
          {places.map(place => (
            <li key={place.key} className={css.entry}>
              <div className={css.head}>
                <span className={css.name}>{place.name}</span>
                {place.parent !== undefined && <span className={css.sub}>{t('inside', { place: place.parent })}</span>}
                {place.here && <span className={css.tag}>{t('youAreHere')}</span>}
              </div>
              {place.description !== undefined && place.description !== '' && <p className={css.text}>{place.description}</p>}
              {place.features.length > 0 && <p className={css.meta}>{t('features', { list: place.features.join(', ') })}</p>}
              {place.ways.length > 0 && <p className={css.meta}>{t('ways', { list: place.ways.map(way => (way.open ? way.to : t('closedWay', { place: way.to }))).join(', ') })}</p>}
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}

export function ThingsPage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'things', visible)
  return (
    <Page<ReferenceThing> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noThings')}>
      {things => (
        <ul className={css.list}>
          {things.map((thing, index) => (
            <li key={`${thing.where}-${thing.name}-${index}`} className={css.entry}>
              <div className={css.head}>
                <span className={css.name}>{thing.name}{unit(thing.quantity)}</span>
                <span className={css.sub}>{t(thing.where === 'here' ? 'lyingHere' : thing.where === 'worn' ? 'worn' : 'carried')}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}

/** What the player's character has been told of or taken on: promises and appointments first, then what the story has told them of. */
export function QuestsPage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'quests', visible)
  return (
    <Page<ReferenceQuest> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noQuests')}>
      {quests => (
        <>
          <p className={css.meta}>{t('questsHint')}</p>
          <ul className={css.list}>
            {quests.map((quest, index) => (
              <li key={`${quest.kind}-${index}-${quest.text}`} className={css.entry}>
                <div className={css.head}>
                  <span className={css.name}>{quest.text}</span>
                  <span className={css.sub}>{quest.kind === 'commitment' ? t('questPromise') : t('questStory')}</span>
                  {quest.status === 'resolved' && <span className={css.sub}>{t('questSettled', { turn: quest.resolvedTurn ?? quest.turn })}</span>}
                </div>
                {quest.when !== undefined && <p className={css.meta}>{quest.until === undefined ? quest.when : t('questSpan', { from: quest.when, to: quest.until })}{quest.place === undefined ? '' : ` · ${quest.place}`}</p>}
                {quest.with !== undefined && <p className={css.meta}>{t('questWith', { list: quest.with.join(', ') })}</p>}
                {quest.note !== undefined && <p className={css.text}>{quest.note}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Page>
  )
}

/** What the player's character has heard said, believed or suspected, with what they themselves have to go on: never whether it is true. */
export function ClaimsPage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'claims', visible)
  const words = { true: 'claimTrue', false: 'claimFalse', likely: 'claimLikely', unlikely: 'claimUnlikely', open: 'claimOpen', disputed: 'claimDisputed', unresolved: 'claimUnresolved', mixed: 'claimMixed' } as const
  return (
    <Page<ReferenceClaim> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noClaims')}>
      {claims => (
        <>
          <p className={css.meta}>{t('claimsHint')}</p>
          <ul className={css.list}>
            {claims.map((claim, index) => (
              <li key={`${index}-${claim.text}`} className={css.entry}>
                <div className={css.head}>
                  <span className={css.name}>{claim.text}</span>
                  {claim.by !== undefined && <span className={css.sub}>{t('claimBy', { name: claim.by })}</span>}
                </div>
                <p className={css.meta}>{t(words[claim.standing])}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </Page>
  )
}

/** What happened out of sight that the player's character has come to know of, in its own version and with how it came to know. */
export function NewsPage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading } = useReference(sessionId, 'news', visible)
  const how = { told: 'newsTold', inferred: 'newsInferred' } as const
  return (
    <Page<ReferenceNews> reading={reading} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noNews')}>
      {news => (
        <>
          <p className={css.meta}>{t('newsHint')}</p>
          <ul className={css.list}>
            {news.map((entry, index) => (
              <li key={`${index}-${entry.text}`} className={css.entry}>
                <div className={css.head}><span className={css.name}>{entry.text}</span></div>
                <p className={css.meta}>{t(how[entry.how])}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </Page>
  )
}

function Block({ title, children }: { title: string | undefined; children: ReactNode }): ReactNode {
  return <section className={css.block}><h3 className={css.heading}>{title}</h3>{children}</section>
}

/** A character as the audience may see them: the blocks the host left out are simply absent. */
export function ProfileCard({ profile, t, named = true, editable }: { profile: ReferenceProfile; t: SectionProps['t']; named?: boolean; editable?: { sessionId: string; refresh: () => void } }): ReactNode {
  const [editing, setEditing] = useState<number>()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const save = (memory: number): void => {
    if (editable === undefined) return
    setBusy(true)
    setFailure(undefined)
    editMemory(editable.sessionId, memory, draft).then(
      () => { setBusy(false); setEditing(undefined); editable.refresh() },
      (error: unknown) => { setBusy(false); setFailure(error instanceof Error ? error.message : String(error)) },
    )
  }
  const forget = (memory: number): void => {
    if (editable === undefined) return
    setBusy(true)
    setFailure(undefined)
    forgetMemory(editable.sessionId, memory).then(
      () => { setBusy(false); setEditing(undefined); editable.refresh() },
      (error: unknown) => { setBusy(false); setFailure(error instanceof Error ? error.message : String(error)) },
    )
  }
  return (
    <div>
      <div className={css.head}>
        {named && <span className={css.title}>{profile.name}</span>}
        {[profile.pronouns, profile.gender, profile.age].filter(part => part !== undefined && part !== '').map(part => <span key={part} className={css.sub}>{part}</span>)}
      </div>
      {profile.aliases.length > 0 && <p className={css.meta}>{t('aliases', { list: profile.aliases.join(', ') })}</p>}
      {profile.summary !== undefined && profile.summary !== '' && <p className={css.text}>{profile.summary}</p>}
      {(profile.publicState !== '' || (profile.activity ?? '') !== '' || (profile.innerState ?? '') !== '') && (
        <Block title={t('now')}>
          {profile.publicState !== '' && <p className={css.text}>{profile.publicState}</p>}
          {(profile.activity ?? '') !== '' && <p className={css.meta}>{t('doing')}: {profile.activity}</p>}
          {(profile.innerState ?? '') !== '' && <p className={css.meta}>{t('feeling')}: {profile.innerState}</p>}
        </Block>
      )}
      {profile.appearance !== '' && <Block title={t('appearance')}><p className={css.text}>{profile.appearance}</p></Block>}
      {(profile.personality ?? '') !== '' && <Block title={t('personality')}><p className={css.text}>{profile.personality}</p></Block>}
      {(profile.background ?? '') !== '' && <Block title={t('background')}><p className={css.text}>{profile.background}</p></Block>}
      {profile.speech !== undefined && (profile.speech.style !== '' || profile.speech.examples.length > 0) && (
        <Block title={t('speech')}>
          {profile.speech.style !== '' && <p className={css.text}>{profile.speech.style}</p>}
          {profile.speech.examples.map(example => <p key={example} className={css.meta}>“{example}”</p>)}
        </Block>
      )}
      {profile.values.length > 0 && <Block title={t('values')}><ul className={css.list}>{profile.values.map(value => <li key={value.name} className={css.text}>{value.name}: {value.value}</li>)}</ul></Block>}
      {(profile.goals ?? []).length > 0 && (
        <Block title={t('goals')}>
          <ul className={css.list}>
            {(profile.goals ?? []).map(goal => (
              <li key={goal.name} className={css.entry}>
                <span className={css.name}>{goal.name}</span>
                {goal.deadline !== undefined && <span className={css.sub}> {t('deadline', { when: goal.deadline })}</span>}
                <p className={css.text}>{goal.description}</p>
                {goal.plan.length > 0 && <p className={css.meta}>{goal.plan.join(' → ')}</p>}
              </li>
            ))}
          </ul>
        </Block>
      )}
      {(profile.groups ?? []).length > 0 && <Block title={t('groups')}><ul className={css.list}>{(profile.groups ?? []).map(group => <li key={group.name} className={css.text}>{group.name} <span className={css.sub}>{group.role}</span></li>)}</ul></Block>}
      {profile.beliefs !== undefined && profile.totals !== undefined && profile.beliefs.length > 0 && (
        <Block title={t('beliefs', { count: profile.totals.beliefs })}>
          <ul className={css.list}>
            {profile.beliefs.map(belief => (
              <li key={belief.id} className={css.entry}>
                {editing === belief.id
                  ? (
                      <div className={css.actions}>
                        <Input value={draft} disabled={busy} autoFocus onChange={event => { setDraft(event.target.value) }} onKeyDown={event => {
                          if (event.key === 'Enter' && !busy) save(belief.id)
                          if (event.key === 'Escape' && !busy) setEditing(undefined)
                        }} />
                        <Button size="sm" variant="primary" disabled={busy} onClick={() => { save(belief.id) }}>{t('save')}</Button>
                        <Button size="sm" disabled={busy} onClick={() => { setEditing(undefined) }}>{t('cancel')}</Button>
                      </div>
                    )
                  : (
                      <>
                        <p className={css.text}>{belief.text}</p>
                        <p className={css.meta}>{t(belief.confidence)} · {t('turn', { turn: belief.turn })}</p>
                        {editable !== undefined && (
                          <div className={css.actions}>
                            <Button size="sm" disabled={busy} onClick={() => { setDraft(belief.text); setFailure(undefined); setEditing(belief.id) }}>{t('edit')}</Button>
                            <Button size="sm" disabled={busy} onClick={() => { forget(belief.id) }}>{t('forget')}</Button>
                          </div>
                        )}
                      </>
                    )}
              </li>
            ))}
          </ul>
          {failure !== undefined && <p className={css.meta}>{t('failed', { message: failure })}</p>}
          {profile.totals.beliefs > profile.beliefs.length && <p className={css.meta}>{t('showing', { shown: profile.beliefs.length, count: profile.totals.beliefs })}</p>}
        </Block>
      )}
      {profile.recollections !== undefined && profile.totals !== undefined && profile.recollections.length > 0 && (
        <Block title={t('recollections', { count: profile.totals.recollections })}>
          <ul className={css.list}>
            {profile.recollections.map((recollection, index) => (
              <li key={index} className={css.entry}>
                <p className={css.text}>{recollection.text}</p>
                <p className={css.meta}>{t(recollection.mode)} · {t('turn', { turn: recollection.turn })}</p>
              </li>
            ))}
          </ul>
          {profile.totals.recollections > profile.recollections.length && <p className={css.meta}>{t('showing', { shown: profile.recollections.length, count: profile.totals.recollections })}</p>}
        </Block>
      )}
    </div>
  )
}

/** The player's own page: what they are, feel and want, and everything they remember. */
export function ProfilePage({ t, sessionId, visible }: SectionProps): ReactNode {
  const { reading, refresh } = useReference(sessionId, 'profile', visible)
  const shown: Shown<ReferenceProfile> = reading
  return (
    <Page<ReferenceProfile> reading={shown} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noProfile')}>
      {([profile]) => profile === undefined ? null : <ProfileCard profile={profile} t={t} editable={{ sessionId, refresh }} />}
    </Page>
  )
}

/** Another character, as an observer sees them; read only while it is open. */
function Observed({ t, sessionId, character }: { t: SectionProps['t']; sessionId: string; character: string }): ReactNode {
  const { reading } = useReference(sessionId, 'profile', true, character)
  const shown: Shown<ReferenceProfile> = reading
  return (
    <Page<ReferenceProfile> reading={shown} className={css.message ?? ''} loading={t('loading')} failed={message => t('failed', { message })} empty={t('noProfile')}>
      {([profile]) => profile === undefined ? null : <ProfileCard profile={profile} t={t} named={false} />}
    </Page>
  )
}
