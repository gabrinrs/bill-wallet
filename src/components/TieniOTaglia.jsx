// TieniOTaglia.jsx — il gioco sugli abbonamenti, giocabile dal sito senza iscriversi
import { useState, useEffect } from 'react'
import { ChevronLeft, X, Scissors, Check, Tv, Music, Package, Film, Trophy, Play, Dumbbell, Cloud, Zap, Flame, Phone } from 'lucide-react'
import { CARTE, IMPORTI, nomeCarta, totaleAnnuo, euro } from '../lib/gioco'
import { track } from '../lib/analytics'

const ICONE = { netflix: Tv, spotify: Music, prime: Package, disney: Film, dazn: Trophy, youtube: Play, palestra: Dumbbell, cloud: Cloud }
const BOLLETTE = [{ id: 'luce', nome: 'Luce', Icona: Zap }, { id: 'gas', nome: 'Gas', Icona: Flame }, { id: 'telefono', nome: 'Telefono', Icona: Phone }]

// onSalva riceve { voci: [{ id, importo, taglia }], interesse, il }: "il" è l'ora, e distingue una partita dall'altra
// ph-no-capture: nomi e importi restano fuori anche dalle registrazioni delle sessioni PostHog
export default function TieniOTaglia({ iscritto, onSalva, onChiudi }) {
  const [passo, setPasso] = useState(0)
  const [risposte, setRisposte] = useState({}) // id carta → { id, importo, taglia } oppure null = "Non ce l'ho"
  const [importo, setImporto] = useState(undefined) // undefined = non scelto, null = "Non lo so"
  const [avviso, setAvviso] = useState('')
  const [salvando, setSalvando] = useState(false)

  const carta = CARTE[passo]
  const voci = CARTE.map(c => risposte[c.id]).filter(Boolean)
  const daTagliare = voci.filter(v => v.taglia)

  useEffect(() => {
    window.scrollTo(0, 0)
    // Solo conteggi: nomi e importi restano fuori da PostHog
    if (passo === CARTE.length) track('gioco_finito', { abbonamenti: voci.length, da_cancellare: daTagliare.length })
  }, [passo])

  const vaiA = (nuovo) => {
    setPasso(nuovo)
    setImporto(risposte[CARTE[nuovo]?.id]?.importo)
    setAvviso('')
  }
  const rispondi = (risposta) => {
    // Alla prima risposta, non all'apertura: il video iniziale copre il gioco per qualche secondo
    if (!Object.keys(risposte).length) track('gioco_iniziato', { iscritto })
    setRisposte(r => ({ ...r, [carta.id]: risposta }))
    vaiA(passo + 1)
  }
  const scegli = (taglia) => {
    if (importo === undefined) { setAvviso('Scegli prima quanto paghi, anche a occhio.'); return }
    rispondi({ id: carta.id, importo, taglia })
  }
  const salva = async (interesse = null) => {
    setSalvando(true)
    setAvviso('')
    try {
      await onSalva({ voci, interesse, il: Date.now() })
    } catch (e) {
      console.error(e)
      setAvviso('Non siamo riusciti a salvare la lista. Controlla la connessione e riprova.')
      setSalvando(false)
    }
  }

  const barra = (
    <div className="flex items-center justify-between mb-6">
      {passo > 0
        ? <button onClick={() => vaiA(passo - 1)} aria-label="Torna alla carta precedente" className="p-2 -ml-2 rounded-xl text-gray-600"><ChevronLeft size={22} aria-hidden="true" /></button>
        : <span className="w-9" />}
      <p className="text-sm font-medium text-gray-500">{carta ? `${passo + 1} di ${CARTE.length}` : 'Risultato'}</p>
      <button onClick={onChiudi} aria-label="Chiudi il gioco" className="p-2 -mr-2 rounded-xl text-gray-600"><X size={22} aria-hidden="true" /></button>
    </div>
  )
  const cornice = (contenuto) => (
    <div className="ph-no-capture min-h-screen bg-[#f0f7f6]" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <div className="mx-auto px-5 py-5" style={{ maxWidth: 430 }}>{barra}{contenuto}</div>
    </div>
  )
  const messaggioAvviso = <p role="alert" className="text-sm text-red-600 text-center min-h-[20px] mt-3">{avviso}</p>

  if (carta) {
    const Icona = ICONE[carta.id]
    return cornice(
      <>
        <h1 className="text-2xl font-bold text-gray-900 text-center mb-5">Tieni o taglia?</h1>
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 text-center">
          <div className="w-16 h-16 rounded-2xl bg-bolly-50 flex items-center justify-center mx-auto mb-3"><Icona size={30} className="text-bolly-500" aria-hidden="true" /></div>
          <p className="text-xl font-bold text-gray-900">{carta.nome}</p>
          <p className="text-sm text-gray-500 mt-4 mb-2">Quanto paghi al mese?</p>
          <div className="grid grid-cols-3 gap-2">
            {[...IMPORTI, null].map(n => (
              <button key={String(n)} aria-pressed={importo === n} onClick={() => { setImporto(n); setAvviso('') }}
                className={`py-2.5 rounded-xl border text-sm font-semibold ${importo === n ? 'bg-bolly-500 border-bolly-500 text-white' : 'bg-white border-gray-200 text-gray-700'}`}>
                {n === null ? 'Non lo so' : `${n} €`}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-500 mt-2">Va bene anche a occhio. Se paghi ogni anno, dividi per 12.</p>
        </div>
        {messaggioAvviso}
        <div className="grid grid-cols-2 gap-3 mt-2">
          <button onClick={() => scegli(false)} className="py-3.5 rounded-xl bg-bolly-500 text-white font-semibold flex items-center justify-center gap-2"><Check size={18} aria-hidden="true" />Tieni</button>
          <button onClick={() => scegli(true)} className="py-3.5 rounded-xl bg-gray-900 text-white font-semibold flex items-center justify-center gap-2"><Scissors size={18} aria-hidden="true" />Taglia</button>
        </div>
        <button onClick={() => rispondi(null)} className="w-full py-3 mt-2 text-gray-600 font-medium">Non ce l'ho</button>
      </>
    )
  }

  if (voci.length === 0) return cornice(
    <div className="text-center">
      <h1 className="text-2xl font-bold text-gray-900 mb-2">Qui non c'è niente da tagliare.</h1>
      <p className="text-gray-600 mb-5">Vediamo le bollette: luce, gas o telefono?</p>
      <div className="grid grid-cols-3 gap-3">
        {BOLLETTE.map(({ id, nome, Icona }) => (
          <button key={id} disabled={salvando} onClick={() => salva(id)} className="bg-white rounded-2xl border border-gray-200 py-5 font-semibold text-gray-900 disabled:opacity-50">
            <Icona size={26} className="text-bolly-500 mx-auto mb-2" aria-hidden="true" />{nome}
          </button>
        ))}
      </div>
      {messaggioAvviso}
    </div>
  )

  const totale = totaleAnnuo(voci)
  const risparmio = totaleAnnuo(daTagliare)
  const daControllare = voci.filter(v => v.importo === null)
  return cornice(
    <>
      <div className="text-center mb-5">
        {totale > 0 && <>
          <p className="text-gray-600">I tuoi abbonamenti costano circa</p>
          <p className="text-4xl font-extrabold text-gray-900 my-1">{euro(totale)}</p>
          <p className="text-gray-600">l'anno</p>
        </>}
        <p className="text-lg font-semibold text-bolly-700 mt-3">
          {daTagliare.length === 0 ? 'Hai deciso di tenere tutto.'
            : risparmio === 0 ? `Da cancellare: ${daTagliare.map(v => nomeCarta(v.id)).join(', ')}.`
            : `${daTagliare.length === 1 ? `Cancellando ${nomeCarta(daTagliare[0].id)}` : `Cancellandone ${daTagliare.length}`} risparmi ${euro(risparmio)} l'anno.`}
        </p>
      </div>
      <ul className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-100">
        {voci.map(v => (
          <li key={v.id} className="flex items-center justify-between px-4 py-3">
            <span className="text-gray-900">{nomeCarta(v.id)}{v.taglia && <span className="text-sm text-gray-500"> · da cancellare</span>}</span>
            <span className="text-sm font-medium text-gray-700">{v.importo === null ? 'da controllare' : `${v.importo} €/mese`}</span>
          </li>
        ))}
      </ul>
      {daControllare.length > 0 && <p className="text-xs text-gray-500 mt-2">Gli importi da controllare non sono nel totale.</p>}
      {messaggioAvviso}
      <button disabled={salvando} onClick={() => salva()} className="w-full py-3.5 mt-2 rounded-xl bg-bolly-500 text-white font-semibold disabled:opacity-50">
        {salvando ? 'Salvataggio...' : daTagliare.length === 0 ? 'Salva la mia lista' : daTagliare.length === 1 ? 'Ricordami di cancellarlo' : 'Ricordami di cancellarli'}
      </button>
      <p className="text-xs text-gray-500 text-center mt-3">
        {daTagliare.length > 0 && 'Fra 7 giorni ti chiediamo se l\'hai fatto, con una notifica e un\'email. '}
        {!iscritto && 'Serve un account gratuito, senza carta di credito.'}
      </p>
    </>
  )
}
