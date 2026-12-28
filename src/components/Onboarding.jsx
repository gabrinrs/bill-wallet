// Onboarding.jsx — Welcome screens + guida primo contratto/bolletta per nuovi utenti Bolly

import { useState, useRef, useEffect } from 'react'
import { Bell, ChevronLeft, Sparkles, Check, Package, PenLine, HelpCircle, Upload, Loader2 } from 'lucide-react'
import { subscribeToPush } from '../lib/pushNotifications'
import { track } from '../lib/analytics'
import { formatEuro, formatData } from '../lib/helpers'
import { CATEGORIE, FORNITORI } from '../lib/categorie'
import { Zap, Flame, Droplets, Phone, Wifi, Shield, Tv, Repeat, CreditCard, Landmark } from 'lucide-react'

const IconMap = { Zap, Flame, Droplets, Phone, Wifi, Shield, Package, Tv, Repeat, CreditCard, Landmark }

function Tooltip({ text }) {
  return (
    <div className="flex items-start gap-2 mb-2 px-3 py-2 bg-bolly-50 border border-bolly-200 rounded-xl">
      <HelpCircle size={16} className="text-bolly-500 mt-0.5 flex-shrink-0" />
      <p className="text-xs text-bolly-700 leading-relaxed">{text}</p>
    </div>
  )
}

export default function Onboarding({ emailDedicata, userId, onComplete, onCreateContratto, onCreateBolletta, onCaricaBolletta, daGioco }) {
  const listaDalGioco = daGioco?.voci.length > 0 // ha già salvato i suoi abbonamenti: gli proponiamo subito la luce
  const [phase, setPhase] = useState(daGioco ? 'contratto' : 'slides') // 'slides' | 'contratto' | 'bolletta' | 'done'
  const [pushLoading, setPushLoading] = useState(false)
  const [pushResult, setPushResult] = useState(null)

  // Form contratto guidato
  const [contrattoStep, setContrattoStep] = useState(daGioco ? 1 : 0) // 0=categoria, 1=fornitore, 2=dettagli
  const [customMode, setCustomMode] = useState(false)
  const [customText, setCustomText] = useState('')
  const [contrattoForm, setContrattoForm] = useState({
    categoria: daGioco ? daGioco.interesse || 'luce' : '', fornitore: '', intestatario: '', codice: '',
    metodo_ricezione: 'email', domiciliazione: false, data_inizio: '', data_fine: '', note: '',
    ricorrente: false, importo_ricorrente: '', frequenza: 'mensile', prossimo_addebito: '',
  })
  const [savingContratto, setSavingContratto] = useState(false)
  const [newContrattoId, setNewContrattoId] = useState(null)

  // Form bolletta guidata
  const [bollettaForm, setBollettaForm] = useState({
    importo: '', scadenza: '', periodo: '', metodo_pagamento: null,
  })
  const [savingBolletta, setSavingBolletta] = useState(false)
  // 17 nov 2026: chi non ha la bolletta sotto mano può finire senza inventarsi un importo
  const [senzaBolletta, setSenzaBolletta] = useState(false)
  // 10 dic 2026: bolletta da PDF o foto. undefined = non usato, null = PDF inviato e non ancora comparso
  const [daFile, setDaFile] = useState(undefined)
  const [caricando, setCaricando] = useState(false)
  const [erroreFile, setErroreFile] = useState('')
  const fileRef = useRef(null)

  const updateContratto = (f, v) => setContrattoForm(p => ({ ...p, [f]: v }))
  const updateBolletta = (f, v) => setBollettaForm(p => ({ ...p, [f]: v }))

  // PostHog (6 nov 2026): un evento per ogni schermata del primo avvio, per vedere dove ci si ferma
  const nomePasso = phase === 'slides'
    ? 'benvenuto'
    : phase === 'contratto'
      ? (['contratto_categoria', 'contratto_fornitore', 'contratto_dettagli'][contrattoStep] || `contratto_${contrattoStep}`)
      : phase
  useEffect(() => { track('onboarding_passo', { passo: nomePasso }) }, [nomePasso])

  const handleActivatePush = async () => {
    setPushLoading(true)
    const success = await subscribeToPush(userId)
    setPushResult(success ? 'ok' : 'denied')
    if (!success) track('push_rifiutate', { dove: 'onboarding', motivo: 'telefono' })
    setPushLoading(false)
  }

  const handleFinish = () => {
    onComplete()
  }

  const handleArrivoBollette = () => {
    track('onboarding_arrivo_bollette')
    onComplete('arrivo-bollette')
  }

  // "Salta": separato da "completato", così in PostHog si vede chi salta e da quale schermata
  const handleSalta = () => {
    track('onboarding_saltato', { passo: nomePasso })
    onComplete()
  }

  const handleSaveContratto = async () => {
    setSavingContratto(true)
    try {
      const data = { ...contrattoForm }
      if (!data.data_inizio) data.data_inizio = null
      if (data.ricorrente) {
        data.importo_ricorrente = parseFloat(data.importo_ricorrente)
        if (!data.data_fine) data.data_fine = null
        if (!data.prossimo_addebito) data.prossimo_addebito = null
      } else { delete data.importo_ricorrente; delete data.frequenza; delete data.prossimo_addebito; delete data.data_fine }
      const result = await onCreateContratto(data)
      setNewContrattoId(result?.id || result)
      setPhase('bolletta')
    } catch (e) { console.error(e) }
    setSavingContratto(false)
  }

  const handleBollettaDopo = () => {
    track('onboarding_bolletta_dopo')
    setSenzaBolletta(true)
    setPhase('done')
  }

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setCaricando(true)
    setErroreFile('')
    try {
      setDaFile(await onCaricaBolletta(file, newContrattoId))
      setPhase('done')
    } catch (err) {
      console.error(err)
      setErroreFile('Non siamo riusciti a leggere il file. Riprova, oppure scrivi i dati qui sotto.')
    }
    setCaricando(false)
  }

  const handleSaveBolletta = async () => {
    setSavingBolletta(true)
    try {
      await onCreateBolletta({
        contratto_id: newContrattoId,
        importo: parseFloat(bollettaForm.importo),
        scadenza: bollettaForm.scadenza,
        periodo: bollettaForm.periodo ? bollettaForm.periodo + '-01' : null,
        metodo_pagamento: bollettaForm.metodo_pagamento,
        fonte: 'manuale',
        stato_elaborazione: 'ok',
      })
      setPhase('done')
    } catch (e) { console.error(e) }
    setSavingBolletta(false)
  }

  // ========================
  // PHASE: BENVENUTO (schermata unica, 10 dic 2026: prima erano 3 slide)
  // ========================
  if (phase === 'slides') {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col">
        <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
          <div className="w-20 h-20 rounded-2xl flex items-center justify-center mb-6 shadow-lg"
               style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
            <span className="text-white font-pacifico" aria-hidden="true"
                  style={{ fontSize: '38px', transform: 'translateX(-3px)', display: 'block', lineHeight: 1 }}>B</span>
          </div>
          <h1 className="text-2xl font-bold text-gray-900 mb-3">Il RID paga.<br />Bolly controlla.</h1>
          <p className="text-gray-500 leading-relaxed max-w-sm">
            Carica le bollette di luce, gas e acqua: le mettiamo in ordine e ti avvisiamo se una
            supera di almeno il 30% la media delle ultime tre.
          </p>
        </div>

        <div className="px-8 pb-10 pt-4">
          <button onClick={() => setPhase('contratto')}
            className="w-full py-3.5 rounded-xl font-semibold text-white shadow-sm transition-all active:scale-[0.98]"
            style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
            Iniziamo
          </button>
        </div>
      </div>
    )
  }

  // ========================
  // PHASE: CONTRATTO GUIDATO
  // ========================
  if (phase === 'contratto') {
    const totalDots = 3 // benvenuto + contratto + bolletta
    const currentDot = 1

    // Step 0: Categoria
    if (contrattoStep === 0) {
      return (
        <div className="min-h-screen bg-gray-50 flex flex-col">
          <div className="flex justify-end px-6 pt-4">
            <button onClick={handleSalta} className="text-gray-400 text-sm font-medium px-3 py-1">Salta</button>
          </div>
          <div className="flex-1 px-6 pt-2 pb-6 overflow-y-auto">
            <div className="text-center mb-6">
              <h1 className="text-xl font-bold text-gray-900 mb-1">{listaDalGioco ? 'Quale contratto aggiungiamo?' : 'Aggiungiamo il tuo primo contratto!'}</h1>
              <p className="text-sm text-gray-500">Ci vogliono meno di 30 secondi</p>
            </div>
            <Tooltip text="Che tipo di spesa vuoi aggiungere? Seleziona la categoria che più si avvicina al tuo contratto." />
            <div className="grid grid-cols-2 gap-3 mt-3">
              {CATEGORIE.map(cat => {
                const Icon = IconMap[cat.icon] || Package
                return (
                  <div key={cat.id}
                    onClick={() => { updateContratto('categoria', cat.id); setCustomMode(cat.freeText || false); setCustomText(''); setContrattoStep(1) }}
                    className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 text-center cursor-pointer active:scale-[0.98] transition-transform">
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-12 h-12 rounded-xl flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                        <Icon size={24} style={{ color: cat.color }} />
                      </div>
                      <p className="font-medium text-gray-900">{cat.label}</p>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          <div className="px-8 pb-10 pt-4">
            <div className="flex items-center justify-center gap-2">
              {Array.from({ length: totalDots }).map((_, i) => (
                <div key={i} className={`h-2 rounded-full transition-all duration-300 ${i === currentDot ? 'w-8 bg-bolly-500' : 'w-2 bg-gray-200'}`} />
              ))}
            </div>
          </div>
        </div>
      )
    }

    // Step 1: Fornitore
    if (contrattoStep === 1) {
      const catInfo = CATEGORIE.find(c => c.id === contrattoForm.categoria)
      const fornitori = FORNITORI[contrattoForm.categoria] || []
      const proponiLuce = listaDalGioco && contrattoForm.categoria === 'luce'

      if (catInfo?.freeText || customMode) {
        return (
          <div className="min-h-screen bg-gray-50 flex flex-col">
            <div className="flex justify-end px-6 pt-4">
              <button onClick={handleSalta} className="text-gray-400 text-sm font-medium px-3 py-1">Salta</button>
            </div>
            <div className="flex-1 px-6 pt-2 pb-6">
              <div className="flex items-center gap-3 mb-4">
                <button onClick={() => catInfo?.freeText ? setContrattoStep(0) : setCustomMode(false)} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
                <h1 className="text-xl font-bold text-gray-900">Cosa devi pagare?</h1>
              </div>
              <Tooltip text="Scrivi il nome del fornitore o una descrizione del pagamento." />
              <div className="space-y-3 mt-3">
                <input type="text" value={customText} onChange={e => setCustomText(e.target.value)} placeholder={catInfo?.placeholder || 'Nome fornitore o descrizione...'} autoFocus
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-base" />
                <button onClick={() => { updateContratto('fornitore', customText); setContrattoStep(2) }} disabled={!customText.trim()}
                  className="w-full py-3 bg-bolly-500 text-white rounded-xl font-semibold disabled:opacity-40">Continua</button>
              </div>
            </div>
          </div>
        )
      }

      return (
        <div className="min-h-screen bg-gray-50 flex flex-col">
          <div className="flex justify-end px-6 pt-4">
            <button onClick={handleSalta} className="text-gray-400 text-sm font-medium px-3 py-1">Salta</button>
          </div>
          <div className="flex-1 px-6 pt-2 pb-6 overflow-y-auto">
            <div className="flex items-center gap-3 mb-4">
              <button onClick={() => setContrattoStep(0)} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
              <h1 className="text-xl font-bold text-gray-900">{proponiLuce ? 'La tua lista è salva. E la luce?' : 'Seleziona fornitore'}</h1>
            </div>
            {proponiLuce
              ? <p className="text-sm text-gray-500">Scegli il fornitore, bastano 30 secondi. La bolletta la controlliamo noi.</p>
              : <Tooltip text="Chi è il fornitore di questo contratto? Scegli dalla lista o scrivi un nome personalizzato." />}
            <div className="space-y-2 mt-3">
              {fornitori.map(f => (
                <div key={f} onClick={() => { updateContratto('fornitore', f); setContrattoStep(2) }}
                  className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 cursor-pointer active:scale-[0.98] transition-transform">
                  <p className="font-medium text-gray-900">{f}</p>
                </div>
              ))}
              <div onClick={() => setCustomMode(true)}
                className="bg-white rounded-2xl border-dashed border-2 border-gray-200 p-4 cursor-pointer">
                <div className="flex items-center gap-2 text-gray-500"><PenLine size={18} /><p className="font-medium">Scrivi nome personalizzato...</p></div>
              </div>
            </div>
            {daGioco && <button onClick={handleSalta} className="w-full py-3 mt-4 rounded-xl border border-bolly-500 text-bolly-600 font-semibold">Non ora, vai alla Home</button>}
          </div>
        </div>
      )
    }

    // Step 2: Dettagli contratto
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col">
        <div className="flex justify-end px-6 pt-4">
          <button onClick={handleSalta} className="text-gray-400 text-sm font-medium px-3 py-1">Salta</button>
        </div>
        <div className="flex-1 px-6 pt-2 pb-6 overflow-y-auto">
          <div className="flex items-center gap-3 mb-4">
            <button onClick={() => setContrattoStep(1)} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
            <h1 className="text-xl font-bold text-gray-900">Dettagli contratto</h1>
          </div>

          <Tooltip text="Compila i dettagli del tuo contratto. Solo la domiciliazione è importante, il resto è opzionale." />

          <div className="space-y-4 mt-3">
            <div>
              <Tooltip text="A chi è intestato il contratto? Di solito il tuo nome e cognome." />
              <label className="block text-sm font-medium text-gray-700 mb-1">Intestatario</label>
              <input type="text" value={contrattoForm.intestatario} onChange={e => updateContratto('intestatario', e.target.value)} placeholder="Nome e cognome"
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
            </div>

            <div>
              <Tooltip text="Lo trovi sulla bolletta. Non è obbligatorio, puoi aggiungerlo dopo." />
              <label className="block text-sm font-medium text-gray-700 mb-1">Codice cliente / N° contratto</label>
              <input type="text" value={contrattoForm.codice} onChange={e => updateContratto('codice', e.target.value)} placeholder="Opzionale"
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
            </div>

            <div>
              <Tooltip text="Come ricevi le bollette di questo contratto?" />
              <label className="block text-sm font-medium text-gray-700 mb-1">Ricezione bollette</label>
              <div className="flex gap-2">
                {['email', 'portale', 'cartaceo'].map(m => (
                  <button key={m} onClick={() => updateContratto('metodo_ricezione', m)}
                    className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${contrattoForm.metodo_ricezione === m ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}>
                    {m.charAt(0).toUpperCase() + m.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <Tooltip text="Se il pagamento viene addebitato in automatico sul conto, attiva questa opzione." />
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium text-gray-700">Domiciliazione bancaria</label>
                <button onClick={() => updateContratto('domiciliazione', !contrattoForm.domiciliazione)} className={`w-12 h-7 rounded-full transition-colors ${contrattoForm.domiciliazione ? 'bg-bolly-500' : 'bg-gray-300'}`}>
                  <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${contrattoForm.domiciliazione ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Data inizio contratto</label>
              <input type="date" value={contrattoForm.data_inizio} onChange={e => updateContratto('data_inizio', e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
            </div>

            {/* Ricorrente */}
            <div className="pt-2 border-t border-gray-100">
              <Tooltip text="Attiva se paghi sempre lo stesso importo (es. abbonamento Netflix, rata finanziamento). Bolly ti avviserà prima di ogni scadenza." />
              <div className="flex items-center justify-between">
                <div><label className="text-sm font-medium text-gray-700">Importo fisso ricorrente</label><p className="text-xs text-gray-400 mt-0.5">Per abbonamenti e spese a importo fisso</p></div>
                <button onClick={() => updateContratto('ricorrente', !contrattoForm.ricorrente)} className={`w-12 h-7 rounded-full transition-colors ${contrattoForm.ricorrente ? 'bg-pink-500' : 'bg-gray-300'}`}>
                  <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${contrattoForm.ricorrente ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
              </div>
              {contrattoForm.ricorrente && (
                <div className="mt-3 space-y-3 p-3 bg-pink-50 rounded-xl">
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">Importo (€)</label>
                    <input type="number" step="0.01" value={contrattoForm.importo_ricorrente} onChange={e => updateContratto('importo_ricorrente', e.target.value)} placeholder="es. 13.99"
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none" />
                  </div>
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">Frequenza</label>
                    <div className="flex flex-col gap-2">
                      <div className="flex justify-center gap-2">
                        {[{ id: 'mensile', l: 'Mensile' }, { id: 'bimestrale', l: 'Bimestrale' }, { id: 'trimestrale', l: 'Trimestrale' }].map(f => (
                          <button key={f.id} onClick={() => updateContratto('frequenza', f.id)}
                            className={`py-2 px-3 rounded-xl text-sm font-medium border ${contrattoForm.frequenza === f.id ? 'bg-pink-100 border-pink-300 text-pink-700' : 'border-gray-200 text-gray-600'}`}>{f.l}</button>
                        ))}
                      </div>
                      <div className="flex justify-center gap-2">
                        {[{ id: 'semestrale', l: 'Semestrale' }, { id: 'annuale', l: 'Annuale' }].map(f => (
                          <button key={f.id} onClick={() => updateContratto('frequenza', f.id)}
                            className={`py-2 px-3 rounded-xl text-sm font-medium border ${contrattoForm.frequenza === f.id ? 'bg-pink-100 border-pink-300 text-pink-700' : 'border-gray-200 text-gray-600'}`}>{f.l}</button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">Prossimo addebito</label>
                    <input type="date" value={contrattoForm.prossimo_addebito} onChange={e => updateContratto('prossimo_addebito', e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none bg-white text-gray-900"
                      style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                  </div>
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">Data fine (opzionale)</label>
                    <input type="date" value={contrattoForm.data_fine} onChange={e => updateContratto('data_fine', e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none bg-white text-gray-900"
                      style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                    <p className="text-xs text-gray-400 mt-1">{contrattoForm.categoria === 'finanziamento' ? 'Quando termina il piano di rimborso' : 'Quando scade il contratto'}</p>
                  </div>
                </div>
              )}
            </div>
          </div>

          <button onClick={handleSaveContratto} disabled={savingContratto || !contrattoForm.fornitore}
            className="w-full py-3 mt-6 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40 active:scale-[0.98] transition-transform">
            {savingContratto ? 'Salvataggio...' : 'Salva contratto'}
          </button>
        </div>

        <div className="px-8 pb-10 pt-4">
          <div className="flex items-center justify-center gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className={`h-2 rounded-full transition-all duration-300 ${i === 1 ? 'w-8 bg-bolly-500' : 'w-2 bg-gray-200'}`} />
            ))}
          </div>
        </div>
      </div>
    )
  }

  // ========================
  // PHASE: BOLLETTA MANUALE GUIDATA
  // ========================
  if (phase === 'bolletta') {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col">
        <div className="flex justify-end px-6 pt-4">
          <button onClick={handleSalta} className="text-gray-400 text-sm font-medium px-3 py-1">Salta</button>
        </div>
        <div className="flex-1 px-6 pt-2 pb-6 overflow-y-auto">
          <div className="text-center mb-6">
            <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-3">
              <Check size={24} className="text-green-600" />
            </div>
            <h1 className="text-xl font-bold text-gray-900 mb-1">Contratto salvato!</h1>
            <p className="text-sm text-gray-500">Ora aggiungiamo la prima bolletta</p>
          </div>

          {onCaricaBolletta && (
            <div className="mb-3">
              <input ref={fileRef} type="file" accept="application/pdf,image/*" onChange={handleFile} className="hidden" />
              <button onClick={() => fileRef.current?.click()} disabled={caricando}
                className="w-full py-3.5 bg-bolly-500 text-white font-semibold rounded-xl flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-60">
                {caricando
                  ? <><Loader2 size={18} className="animate-spin" aria-hidden="true" />Sto leggendo la bolletta...</>
                  : <><Upload size={18} aria-hidden="true" />Carica PDF o foto</>}
              </button>
              <p className="text-xs text-gray-500 text-center mt-2" role="status">
                {caricando ? 'Può volerci qualche secondo.' : 'Importo e scadenza li leggiamo noi.'}
              </p>
              {erroreFile && (
                <p role="alert" className="mt-2 p-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">{erroreFile}</p>
              )}
            </div>
          )}

          <button onClick={handleBollettaDopo} disabled={caricando}
            className="w-full py-3 mb-5 border border-bolly-300 text-bolly-600 font-medium rounded-xl bg-white active:scale-[0.98] transition-transform disabled:opacity-40">
            Non ce l'ho sotto mano, la aggiungo dopo
          </button>

          {onCaricaBolletta && <p className="text-sm font-medium text-gray-700 text-center mb-3">Oppure scrivila a mano</p>}

          <Tooltip text="Inserisci i dati dell'ultima bolletta che hai ricevuto per questo contratto. Così Bolly saprà quando scade il prossimo pagamento." />

          <div className="space-y-4 mt-3">
            <div>
              <Tooltip text="Quanto devi pagare? Trovi l'importo sulla bolletta." />
              <label className="block text-sm font-medium text-gray-700 mb-1">Importo (€)</label>
              <input type="number" step="0.01" value={bollettaForm.importo} onChange={e => updateBolletta('importo', e.target.value)} placeholder="es. 85.50"
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
            </div>

            <div>
              <Tooltip text="Entro quando va pagata? La trovi sulla bolletta." />
              <label className="block text-sm font-medium text-gray-700 mb-1">Scadenza</label>
              <input type="date" value={bollettaForm.scadenza} onChange={e => updateBolletta('scadenza', e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
            </div>

            <div>
              <Tooltip text="A che mese si riferisce? Ad esempio, una bolletta della luce potrebbe coprire marzo-aprile." />
              <label className="block text-sm font-medium text-gray-700 mb-1">Periodo di riferimento</label>
              <input type="month" value={bollettaForm.periodo} onChange={e => updateBolletta('periodo', e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
            </div>

            <div>
              <Tooltip text="Come paghi questa bolletta? Scegli il metodo." />
              <label className="block text-sm font-medium text-gray-700 mb-1">Metodo di pagamento</label>
              <div className="flex gap-2 flex-wrap">
                {[{ id: 'rid', l: 'RID' }, { id: 'bollettino', l: 'Bollettino' }, { id: 'manuale', l: 'Manuale' }].map(m => (
                  <button key={m.id} onClick={() => updateBolletta('metodo_pagamento', m.id)}
                    className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${bollettaForm.metodo_pagamento === m.id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}>
                    {m.l}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button onClick={handleSaveBolletta} disabled={savingBolletta || !(parseFloat(bollettaForm.importo) > 0) || !bollettaForm.scadenza}
            className="w-full py-3 mt-6 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40 active:scale-[0.98] transition-transform">
            {savingBolletta ? 'Salvataggio...' : 'Salva bolletta'}
          </button>
        </div>

        <div className="px-8 pb-10 pt-4">
          <div className="flex items-center justify-center gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className={`h-2 rounded-full transition-all duration-300 ${i === 2 ? 'w-8 bg-bolly-500' : 'w-2 bg-gray-200'}`} />
            ))}
          </div>
        </div>
      </div>
    )
  }

  // ========================
  // PHASE: DONE
  // ========================
  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center px-8">
      <div className="w-20 h-20 rounded-full bg-green-100 flex items-center justify-center mb-6">
        <Check size={40} className="text-green-600" />
      </div>
      <h1 className="text-2xl font-bold text-gray-900 mb-3 text-center">Tutto pronto!</h1>
      {senzaBolletta ? (
        <div className="text-gray-500 text-center leading-relaxed mb-8 space-y-3">
          <p>Il tuo primo contratto è salvato.</p>
          <p>
            Quando arriva la bolletta, caricala con il pulsante <strong>+ Aggiungi</strong> in basso (PDF o foto: i dati li leggiamo noi)
            {emailDedicata ? <> oppure girala a <strong className="inline-block max-w-full text-bolly-600 break-all">{emailDedicata}</strong></> : null}.
            Da lì Bolly ti avviserà prima della scadenza.
          </p>
        </div>
      ) : daFile === null ? (
        <div className="text-gray-500 text-center leading-relaxed mb-8 space-y-3">
          <p>Il tuo primo contratto è salvato.</p>
          <p>Il PDF è arrivato ma la bolletta non è ancora comparsa: controlla tra poco in <strong>Bollette</strong>.</p>
        </div>
      ) : (
        <div className="text-gray-500 text-center leading-relaxed mb-8 space-y-3">
          {daFile && (
            <p>
              Abbiamo letto la tua bolletta: <strong className="text-gray-900">{formatEuro(daFile.importo)}</strong>
              {daFile.scadenza && <>, scadenza <strong className="text-gray-900">{formatData(daFile.scadenza)}</strong></>}.
            </p>
          )}
          <p>Il tuo primo contratto e la tua prima bolletta sono stati salvati. Bolly ti avviserà prima di ogni scadenza.</p>
          {emailDedicata && (
            <p>Le prossime puoi girarle a <strong className="inline-block max-w-full text-bolly-600 break-all">{emailDedicata}</strong>: le leggiamo noi.</p>
          )}
        </div>
      )}
      {pushResult === null && (
        <button onClick={handleActivatePush} disabled={pushLoading}
          className="w-full py-3 mb-3 border border-bolly-300 text-bolly-600 font-semibold rounded-xl bg-white flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-40">
          <Bell size={18} aria-hidden="true" />{pushLoading ? 'Attivazione...' : 'Attiva le notifiche'}
        </button>
      )}
      {pushResult === 'ok' && (
        <p role="status" className="w-full bg-green-50 border border-green-200 rounded-xl p-3 mb-3 text-green-700 font-medium text-center flex items-center justify-center gap-2">
          <Sparkles size={18} aria-hidden="true" />Notifiche attivate!
        </p>
      )}
      {pushResult === 'denied' && (
        <p role="status" className="w-full bg-amber-50 border border-amber-200 rounded-xl p-3 mb-3 text-amber-700 text-sm text-center">
          Nessun problema. Potrai attivarle in seguito dalle impostazioni del browser.
        </p>
      )}
      <button onClick={handleFinish}
        className="w-full py-3.5 rounded-xl font-semibold text-white shadow-sm transition-all active:scale-[0.98]"
        style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
        Vai alla Dashboard
      </button>
      {emailDedicata && (
        <button onClick={handleArrivoBollette} className="w-full py-3 mt-2 text-sm font-medium text-bolly-600">
          Fai arrivare le bollette da sole
        </button>
      )}
    </div>
  )
}
