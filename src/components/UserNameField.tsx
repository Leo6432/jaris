import { useState } from 'react'
import { t } from '../../shared/i18n'
import { USER_NAME_MAX, cleanUserName } from '../../shared/userName'
import { SettingGroup, SettingRow } from './SettingsLayout'

/**
 * Étape 623 (Léo : « pouvoir aller dans les options et changer le prénom, car on peut juste le configurer au début ») : le
 * prénom donné au premier lancement, modifiable dans Options → Général. `onSave` rend `false` quand rien n'a été
 * enregistré (la raison s'affiche alors en haut des Options) : le texte tapé reste là pour réessayer.
 */
export default function UserNameField({ name, onSave }: { name: string; onSave: (name: string) => Promise<boolean> }): JSX.Element {
  // null = pas touché : le champ suit le profil, même s'il est relu après l'ouverture.
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedName, setSavedName] = useState<string | null>(null)
  const next = cleanUserName(draft ?? name)
  const changed = next !== '' && next !== name

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!changed || saving) return
    setSaving(true)
    const saved = await onSave(next)
    setSaving(false)
    if (!saved) return
    setDraft(null)
    setSavedName(next)
  }

  return (
    <SettingGroup title={t('app.onboarding.name')}>
      <SettingRow
        label={t('app.onboarding.name')}
        description={savedName !== null && <span role="status">{t('options.name.saved', { name: savedName })}</span>}
      >
        <form className="options-menu__name" onSubmit={(event) => void save(event)}>
          <input
            type="text"
            value={draft ?? name}
            maxLength={USER_NAME_MAX}
            autoComplete="off"
            spellCheck={false}
            aria-label={t('app.onboarding.name')}
            onChange={(event) => {
              setDraft(event.target.value)
              setSavedName(null)
            }}
          />
          <button type="submit" className="options-menu__action" disabled={!changed || saving}>
            {t('scheduled.save')}
          </button>
        </form>
      </SettingRow>
    </SettingGroup>
  )
}
