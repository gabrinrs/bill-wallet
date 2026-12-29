import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { supabase } from './lib/supabase'
import { getContratti, getBollette, createContratto, createBolletta, togglePagata, updateContratto, deleteContratto, deleteBolletta, getSpese, createSpesa, updateSpesa, deleteSpesa, getAbitazioni, createAbitazione, updateAbitazione, deleteAbitazione, getAmici, getRichiesteRicevute, getRichiesteInviate, cercaUtenteBolly, inviaRichiestaAmicizia, accettaAmicizia, rifiutaAmicizia, rimuoviAmico, getContattiEsterni, addContattoEsterno, deleteContattoEsterno, createSplit, getSplitsByUser, getSplitsRicevuti, getSplitByRiferimento, togglePartecipantePagato, deleteSplit, getNotifiche, segnaNotificaLetta, deleteNotifica, getSalvadanai, createSalvadanaio, updateSalvadanaio, deleteSalvadanaio, getAllVersamenti, getVersamentiSalvadanaio, createVersamento, deleteVersamento, getTraguardi, segnaTraguardoVisto, segnaTuttiTraguardiVisti, getStreakScadenze, getRiepilogoMensile, getPianoInfo, checkLimiteFree, FEATURE_PREMIUM, LIMITI_FREE, registraReferral, getReferralStats } from './lib/database'
import { CATEGORIE, FORNITORI, cercaFornitore, getCategoria, PORTALI_PAGAMENTO, CATEGORIE_SPESE, getCategoriaSpesa, CATEGORIE_ENTRATE, getCategoriaEntrata } from './lib/categorie'
import { formatEuro, formatData, formatPeriodo, giorniDa, getStatoBolletta, STATO_CONFIG } from './lib/helpers'
import { subscribeToPush, isPushSubscribed } from './lib/pushNotifications'
import { identifyUser, track, trackScreen, resetAnalytics, setUserProperties } from './lib/analytics'
import Auth, { arrivoDaLinkScaduto } from './components/Auth'
import Onboarding from './components/Onboarding'
import LandingPage from './components/LandingPage'
import VideoSplash from './components/VideoSplash'
import TieniOTaglia from './components/TieniOTaglia'
import DaCancellare from './components/DaCancellare'
import MenuComputer from './components/MenuComputer'
import InboxComputer, { EliminaBolletta } from './components/InboxComputer'
import { ricordaGioco, salvaGioco } from './lib/gioco'
import {
  Home, Plus, Bell, ChevronLeft, ChevronRight, Upload, Check,
  AlertTriangle, Zap, Flame, Droplets, Phone, Wifi, Shield, Package,
  TrendingUp, CalendarDays, Repeat, Tv, CreditCard, Landmark, PenLine, LogOut, Loader2,
  Trash2, ExternalLink, Pencil, Mail, Copy, User, Inbox, FileText, HelpCircle, MessageCircle,
  Menu, X, ChevronDown, Search,
  ShoppingCart, Car, Gamepad2, Heart, Shirt, UtensilsCrossed, MoreHorizontal, Wallet, Camera,
  Banknote, Gift, RotateCcw, Building2, Sun, MapPin, Warehouse, Users, UserPlus, UserCheck, UserX, Clock, Send, Split, CircleDollarSign,
  ArrowUpRight, ArrowDownRight, Scale, ScanLine, PiggyBank, Target, Archive, Download, AlertOctagon,
  Award, Trophy, Share2, Eye, Leaf, Lock, LayoutGrid, Sparkles
} from 'lucide-react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'

// PDF privati, passo 1 (6 nov 2026): "Apri PDF" usa un link temporaneo (5 minuti) firmato da Supabase,
// valido solo per il proprietario. Se qualcosa va storto apre il vecchio link pubblico,
// che funziona finché lo spazio bollette-pdf resta pubblico (passo 4 del PIANO-PDF-PRIVATI).
async function apriPdf(e, pdfUrl) {
  e.preventDefault()
  e.stopPropagation()
  const finestra = window.open('', '_blank') // aperta subito, altrimenti iPhone la blocca come pop-up
  if (finestra) finestra.opener = null
  let url = pdfUrl
  try {
    const path = pdfUrl.split('/bollette-pdf/')[1]
    if (path) {
      const { data } = await supabase.storage.from('bollette-pdf').createSignedUrl(decodeURIComponent(path.split('?')[0]), 300)
      if (data?.signedUrl) url = data.signedUrl
    }
  } catch (err) {
    console.error('Link temporaneo PDF non creato:', err)
  }
  if (finestra) finestra.location.href = url
  else window.location.href = url
}

// Avviso doppioni (6 nov 2026): Make non crea la bolletta se ne esiste già una con stesso importo e scadenza.
// Prima dell'invio a Make leggiamo l'ultima bolletta dell'utente; dopo aspettiamo (max 20 s) che ne compaia una nuova.
// Make ci mette ~4 s (misurato il 6 nov); 40 s su iPhone diventavano quasi un minuto e sembrava bloccato.
// Se non compare, era un doppione. Ritorna una funzione da chiamare dopo l'invio: true = bolletta nuova creata.
async function preparaAttesaBollettaNuova(userId) {
  const { data } = await supabase.from('bollette').select('id').eq('user_id', userId).order('id', { ascending: false }).limit(1)
  const ultimoId = data?.[0]?.id ?? 0
  return async () => {
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 2000))
      const { data: nuove } = await supabase.from('bollette').select('id').eq('user_id', userId).gt('id', ultimoId).neq('fonte', 'ricorrente_auto').limit(1)
      if (nuove?.length) return true
    }
    return false
  }
}

// Lettura di una foto di bolletta: la usano "Nuova bolletta" e il primo accesso.
async function leggiFotoBolletta(file) {
  const compressedBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (ev) => {
      const img = new Image()
      img.onload = () => {
        const canvas = document.createElement('canvas')
        const MAX_SIZE = 1024
        let w = img.width, h = img.height
        if (w > h && w > MAX_SIZE) { h = h * MAX_SIZE / w; w = MAX_SIZE }
        else if (h > MAX_SIZE) { w = w * MAX_SIZE / h; h = MAX_SIZE }
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', 0.8))
      }
      img.onerror = reject
      img.src = ev.target.result
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })

  // Chiama Edge Function OCR
  const { data: { session: authSession } } = await supabase.auth.getSession()
  const res = await fetch('https://iimzetvymamadclfblgy.supabase.co/functions/v1/ocr-bolletta', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authSession?.access_token}`,
    },
    body: JSON.stringify({ image_base64: compressedBase64 }),
  })
  const result = await res.json()
  if (!res.ok) throw new Error(result.error || 'Errore nella scansione')
  if (!result.importo_euro) throw new Error('Non ho trovato l\'importo nella bolletta')
  return result
}

function bollettaDaScansione(result, contrattoId) {
  const bolletta = {
    contratto_id: contrattoId,
    importo: result.importo_euro,
    scadenza: result.data_scadenza,
    emissione: result.data_emissione || null,
    periodo: result.periodo ? result.periodo + '-01' : null,
    periodo_fine: result.periodo_fine ? result.periodo_fine + '-01' : null,
    stato_elaborazione: 'ok',
    fonte: 'scan',
    consumo: result.consumo || null,
    unita_misura: result.unita_misura || null,
    costo_energia: result.costo_energia || null,
  }
  // RID con scadenza passata → già pagata
  if (result.metodo_pagamento === 'rid' && result.data_scadenza && new Date(result.data_scadenza) < new Date()) {
    bolletta.pagata = true
  }
  return bolletta
}

// Primo accesso (10 dic 2026): prima bolletta da PDF o foto, sul contratto appena creato.
// Ritorna importo e scadenza letti, oppure null se il PDF è partito ma la bolletta non si vede ancora.
async function caricaPrimaBolletta(file, contrattoId, userId) {
  if (file.type !== 'application/pdf') {
    const result = await leggiFotoBolletta(file)
    const bolletta = await createBolletta(bollettaDaScansione(result, Number(contrattoId)))
    track('bolletta_scan', { fornitore: result.fornitore, dove: 'onboarding' })
    return { importo: bolletta.importo, scadenza: bolletta.scadenza }
  }
  const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
  const filePath = `${userId}/${timestamp}.pdf`
  const { error: storageError } = await supabase.storage
    .from('bollette-pdf')
    .upload(filePath, file, { contentType: 'application/pdf' })
  if (storageError) throw new Error('Errore nel caricamento del file: ' + storageError.message)

  const pdfUrl = `https://iimzetvymamadclfblgy.supabase.co/storage/v1/object/public/bollette-pdf/${filePath}`
  const attendiBollettaNuova = await preparaAttesaBollettaNuova(userId)
  const { error: invioError } = await supabase.functions.invoke('invia-pdf-make', { body: { pdf_url: pdfUrl, contratto_id: Number(contrattoId) } })
  if (invioError) throw new Error('Errore nell\'invio al sistema di elaborazione')
  if (!(await attendiBollettaNuova())) return null
  track('pdf_upload', { fonte: 'onboarding' })
  const { data } = await supabase.from('bollette').select('importo, scadenza')
    .eq('contratto_id', contrattoId).eq('stato_elaborazione', 'ok').order('id', { ascending: false }).limit(1)
  return data?.[0] || null
}

const IconMap = { Zap, Flame, Droplets, Phone, Wifi, Shield, Package, Tv, Repeat, CreditCard, Landmark, ShoppingCart, Car, Gamepad2, Heart, Home, Shirt, UtensilsCrossed, MoreHorizontal }

const ICONE_ABITAZIONE = [
  { id: 'Home', icon: Home, label: 'Casa' },
  { id: 'Building2', icon: Building2, label: 'Ufficio' },
  { id: 'Sun', icon: Sun, label: 'Casa vacanze' },
  { id: 'MapPin', icon: MapPin, label: 'Altro' },
]

const ICONE_ALTRO = [
  { id: 'Car', icon: Car, label: 'Garage/Box' },
  { id: 'ShoppingCart', icon: ShoppingCart, label: 'Negozio' },
  { id: 'Warehouse', icon: Warehouse, label: 'Magazzino' },
]

function getIconaAbitazione(iconaId) {
  return ICONE_ABITAZIONE.find(i => i.id === iconaId) || ICONE_ALTRO.find(i => i.id === iconaId) || ICONE_ABITAZIONE[0]
}

// ============================================================
// SHARED COMPONENTS
// ============================================================

// Da computer le bollette da pagare sono gialle (come nel riepilogo della Home); sul telefono restano come in STATO_CONFIG
const BADGE_COMPUTER = {
  da_pagare: { box: 'lg:bg-yellow-100 lg:text-yellow-800', dot: 'lg:bg-yellow-500' },
  in_scadenza: { box: 'lg:bg-amber-300 lg:text-amber-900', dot: 'lg:bg-amber-700' },
}

function Badge({ stato }) {
  const cfg = STATO_CONFIG[stato]
  const pc = BADGE_COMPUTER[stato] || { box: '', dot: '' }
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${cfg.bg} ${cfg.text} ${pc.box}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${cfg.dot} ${pc.dot}`} />
      {cfg.label}
    </span>
  )
}

function CategoriaIcon({ categoriaId, size = 20 }) {
  const cat = getCategoria(categoriaId)
  const Icon = IconMap[cat.icon] || Package
  return (
    <div className="flex items-center justify-center w-10 h-10 rounded-xl" style={{ backgroundColor: cat.color + '18' }}>
      <Icon size={size} style={{ color: cat.color }} aria-hidden="true" />
    </div>
  )
}

function Card({ children, className = '', onClick, ...rest }) {
  const interactive = !!onClick
  return (
    <div
      className={`bg-white rounded-2xl border border-gray-100 shadow-sm ${interactive ? 'cursor-pointer active:scale-[0.98] transition-transform' : ''} ${className}`}
      onClick={onClick}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e) } } : undefined}
      {...rest}
    >
      {children}
    </div>
  )
}

function SwipeableCard({ children, className = '', actions = [], onClick }) {
  const containerRef = useRef(null)
  const startXRef = useRef(0)
  const currentXRef = useRef(0)
  const [offsetX, setOffsetX] = useState(0)
  const [swiped, setSwiped] = useState(false)
  const THRESHOLD = 60
  const ACTION_WIDTH = actions.length * 72

  const handleTouchStart = (e) => {
    startXRef.current = e.touches[0].clientX
    currentXRef.current = offsetX
  }
  const handleTouchMove = (e) => {
    const diff = startXRef.current - e.touches[0].clientX
    const newOffset = Math.max(0, Math.min(ACTION_WIDTH, currentXRef.current + diff))
    setOffsetX(newOffset)
  }
  const handleTouchEnd = () => {
    if (offsetX > THRESHOLD) {
      setOffsetX(ACTION_WIDTH)
      setSwiped(true)
    } else {
      setOffsetX(0)
      setSwiped(false)
    }
  }
  const close = () => { setOffsetX(0); setSwiped(false) }

  return (
    <div className="relative overflow-hidden rounded-2xl" ref={containerRef}>
      <div className={`absolute right-0 top-0 bottom-0 flex items-stretch ${offsetX === 0 ? 'lg:hidden' : ''}`} style={{ width: ACTION_WIDTH }}>
        {actions.map((action, i) => (
          <button key={i} onClick={(e) => { e.stopPropagation(); close(); action.onPress() }}
            tabIndex={swiped ? 0 : -1}
            aria-hidden={!swiped}
            aria-label={action.label}
            className={`flex flex-col items-center justify-center gap-1 ${action.className || ''}`}
            style={{ width: 72 }}>
            {action.icon}
            <span className="text-xs font-medium">{action.label}</span>
          </button>
        ))}
      </div>
      <div
        className={`relative bg-white rounded-2xl border border-gray-100 shadow-sm ${onClick && !swiped ? 'cursor-pointer' : ''} ${className}`}
        style={{ transform: `translateX(-${offsetX}px)`, transition: offsetX === 0 || offsetX === ACTION_WIDTH ? 'transform 0.25s ease' : 'none' }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={() => { if (swiped) { close() } else if (onClick) { onClick() } }}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (swiped) { close() } else { onClick() } } } : undefined}
      >
        {children}
      </div>
    </div>
  )
}

function Loading() {
  return (
    <div className="flex items-center justify-center py-12">
      <Loader2 size={28} className="animate-spin text-bolly-500" />
    </div>
  )
}

function SplashScreen() {
  return (
    <div className="min-h-screen bg-[#f0f7f6] flex flex-col items-center justify-center px-6">
      <div className="w-20 h-20 rounded-2xl flex items-center justify-center mx-auto mb-5 shadow-lg" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
        <span className="text-white font-pacifico" style={{ fontSize: '38px', transform: 'translateX(-3px)', display: 'block', lineHeight: 1 }}>B</span>
      </div>
      <h1 className="text-3xl font-pacifico text-bolly-500 mb-2">Bolly</h1>
      <p className="text-gray-500 text-sm">Mai più scadenze dimenticate.</p>
      <div className="mt-8">
        <Loader2 size={24} className="animate-spin text-bolly-400" />
      </div>
    </div>
  )
}

function ResetPassword({ onDone }) {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(false)

  const handleReset = async (e) => {
    e.preventDefault()
    if (newPassword !== confirmPassword) {
      setError('Le password non coincidono.')
      return
    }
    if (newPassword.length < 6) {
      setError('La password deve avere almeno 6 caratteri.')
      return
    }
    setLoading(true)
    setError(null)
    const { error } = await supabase.auth.updateUser({ password: newPassword })
    if (error) {
      setError(error.message)
    } else {
      setSuccess(true)
      setTimeout(() => onDone(), 2000)
    }
    setLoading(false)
  }

  const EyeIcon = ({ show }) => show ? (
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/></svg>
  ) : (
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
  )

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
            <span className="text-white font-pacifico" style={{ fontSize: '30px', transform: 'translateX(-2px)', display: 'block', lineHeight: 1 }}>B</span>
          </div>
          <h1 className="text-2xl font-pacifico text-bolly-500">Bolly</h1>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
          <h2 className="text-lg font-semibold text-gray-900 mb-2">Nuova password</h2>
          <p className="text-sm text-gray-500 mb-4">Scegli una nuova password per il tuo account.</p>

          <form onSubmit={handleReset} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Nuova password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  placeholder="Minimo 6 caratteri"
                  required
                  minLength={6}
                  className="w-full px-3 py-2.5 pr-11 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none"
                />
                <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600" tabIndex={-1}>
                  <EyeIcon show={showPassword} />
                </button>
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Conferma password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  placeholder="Ripeti la password"
                  required
                  minLength={6}
                  className="w-full px-3 py-2.5 pr-11 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none"
                />
                <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600" tabIndex={-1}>
                  <EyeIcon show={showPassword} />
                </button>
              </div>
            </div>

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">{error}</div>
            )}
            {success && (
              <div className="p-3 bg-green-50 border border-green-200 rounded-xl text-sm text-green-700">
                Password aggiornata! Stai per essere reindirizzato...
              </div>
            )}

            <button
              type="submit"
              disabled={loading || success}
              className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-50 hover:bg-bolly-600 transition-colors"
            >
              {loading ? 'Attendere...' : 'Salva nuova password'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

// Avviso conguaglio (6 nov 2026): aumento_pct lo scrive il database quando una bolletta arrivata da sola
// supera del 30% o più la media delle ultime 3 bollette vere del contratto.
function AumentoBadge({ pct }) {
  if (!pct) return null
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-corallo-700 bg-corallo-50 border border-corallo-200 px-2 py-0.5 rounded-full">
      <TrendingUp size={10} aria-hidden="true" /> +{pct}%<span className="sr-only"> rispetto alla media delle ultime 3 bollette</span>
    </span>
  )
}

function FonteBadge({ fonte }) {
  if (fonte === 'email') return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-bolly-700 bg-bolly-50 px-2 py-0.5 rounded-full border border-bolly-100">
      <Mail size={10} />
      Via email
    </span>
  )
  if (fonte === 'upload') return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-bolly-700 bg-bolly-50 px-2 py-0.5 rounded-full border border-bolly-100">
      <Upload size={10} />
      Da PDF
    </span>
  )
  return null
}

function SwipeableContratto({ isOpen, onOpen, onClose, onClick, onEdit, onDelete, children }) {
  const [dragOffset, setDragOffset] = useState(null)
  const startX = useRef(0)
  const moved = useRef(false)
  const ACTIONS_WIDTH = 152
  const OPEN_THRESHOLD = 50

  const targetX = isOpen ? -ACTIONS_WIDTH : 0
  const currentX = dragOffset !== null ? dragOffset : targetX

  const handleTouchStart = (e) => {
    startX.current = e.touches[0].clientX
    moved.current = false
  }
  const handleTouchMove = (e) => {
    const deltaX = e.touches[0].clientX - startX.current
    if (Math.abs(deltaX) > 5) moved.current = true
    const next = Math.max(-ACTIONS_WIDTH - 10, Math.min(10, targetX + deltaX))
    setDragOffset(next)
  }
  const handleTouchEnd = () => {
    if (!moved.current) { setDragOffset(null); return }
    if (dragOffset !== null && dragOffset < -OPEN_THRESHOLD) onOpen()
    else onClose()
    setDragOffset(null)
  }

  const handleCardClick = (e) => {
    if (moved.current) { e.preventDefault(); return }
    if (isOpen) { onClose(); return }
    onClick?.()
  }

  return (
    <div className="relative overflow-hidden rounded-2xl">
      <div className={`absolute inset-y-0 right-0 flex ${currentX === 0 ? 'lg:hidden' : ''}`}>
        <button
          onClick={(e) => { e.stopPropagation(); onEdit() }}
          className="w-[76px] flex flex-col items-center justify-center bg-gray-200 text-gray-700 gap-1 active:bg-gray-300"
          aria-label="Modifica contratto"
        >
          <Pencil size={18} />
          <span className="text-xs font-medium">Modifica</span>
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onDelete() }}
          className="w-[76px] flex flex-col items-center justify-center bg-red-600 text-white gap-1 active:bg-red-700"
          aria-label="Elimina contratto"
        >
          <Trash2 size={18} />
          <span className="text-xs font-medium">Elimina</span>
        </button>
      </div>
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={handleCardClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick?.() } }}
        style={{ transform: `translateX(${currentX}px)`, transition: dragOffset !== null ? 'none' : 'transform 220ms ease-out' }}
        className="relative bg-white rounded-2xl border border-gray-100 shadow-sm cursor-pointer active:scale-[0.98]"
      >
        {children}
      </div>
    </div>
  )
}

function SwipeableSpesa({ isOpen, onOpen, onClose, onEdit, onDelete, children }) {
  const [dragOffset, setDragOffset] = useState(null)
  const startX = useRef(0)
  const moved = useRef(false)
  const ACTIONS_WIDTH = 152
  const OPEN_THRESHOLD = 50

  const targetX = isOpen ? -ACTIONS_WIDTH : 0
  const currentX = dragOffset !== null ? dragOffset : targetX

  const handleTouchStart = (e) => {
    startX.current = e.touches[0].clientX
    moved.current = false
  }
  const handleTouchMove = (e) => {
    const deltaX = e.touches[0].clientX - startX.current
    if (Math.abs(deltaX) > 5) moved.current = true
    const next = Math.max(-ACTIONS_WIDTH - 10, Math.min(10, targetX + deltaX))
    setDragOffset(next)
  }
  const handleTouchEnd = () => {
    if (!moved.current) { setDragOffset(null); return }
    if (dragOffset !== null && dragOffset < -OPEN_THRESHOLD) onOpen()
    else onClose()
    setDragOffset(null)
  }

  const handleClick = (e) => {
    if (moved.current) { e.preventDefault(); return }
    if (isOpen) { onClose(); return }
  }

  return (
    <div className="relative overflow-hidden rounded-xl">
      <div className={`absolute inset-y-0 right-0 flex ${currentX === 0 ? 'lg:hidden' : ''}`}>
        <button
          onClick={(e) => { e.stopPropagation(); onEdit() }}
          className="w-[76px] flex flex-col items-center justify-center bg-gray-200 text-gray-700 gap-1 active:bg-gray-300"
          aria-label="Modifica spesa"
        >
          <Pencil size={18} />
          <span className="text-xs font-medium">Modifica</span>
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onDelete() }}
          className="w-[76px] flex flex-col items-center justify-center bg-red-600 text-white gap-1 active:bg-red-700"
          aria-label="Elimina spesa"
        >
          <Trash2 size={18} />
          <span className="text-xs font-medium">Elimina</span>
        </button>
      </div>
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={handleClick}
        style={{ transform: `translateX(${currentX}px)`, transition: dragOffset !== null ? 'none' : 'transform 220ms ease-out' }}
        className="relative bg-white"
      >
        {children}
      </div>
    </div>
  )
}

// ============================================================
// MODALE PAYWALL
// ============================================================

function ModalePaywall({ onClose, pianoInfo = {} }) {
  const iconMap = { FileText, Split, Building2, Camera, CalendarDays }
  const [pianoSelezionato, setPianoSelezionato] = useState('annuale')

  // CTA e sottotitolo variano in base allo stato del piano
  const isInTrial = pianoInfo.isInTrial
  const trialScaduto = pianoInfo.trialScaduto
  // trial mai usato = piano free e trial_scade_il mai impostato (null)
  const trialDisponibile = pianoInfo.piano === 'free' && !trialScaduto

  // Prezzo annuale: €17,99 per early adopter (signup nei primi 90gg dal lancio), altrimenti €24,99
  const isEarlyAdopter = pianoInfo.isEarlyAdopter === true
  const prezzoAnnuale = isEarlyAdopter ? '€17,99' : '€24,99'
  const prezzoAnnualeMensile = isEarlyAdopter ? '≈ €1,50/mese' : '≈ €2,08/mese'
  const risparmioLabel = isEarlyAdopter ? 'Prezzo riservato early adopter' : 'Risparmia il 30%'

  const ctaLabel = isInTrial
    ? 'Attiva Premium ora'
    : trialDisponibile
      ? 'Inizia 30 giorni gratis'
      : 'Passa a Premium'

  const ctaSubtitle = isInTrial
    ? `Il tuo trial scade tra ${pianoInfo.giorniRimasti} ${pianoInfo.giorniRimasti === 1 ? 'giorno' : 'giorni'}`
    : trialDisponibile
      ? 'Nessun addebito ora · Annulla quando vuoi'
      : 'Accesso immediato a tutte le funzioni'

  return (
    <div className="fixed inset-0 z-[200] flex flex-col" style={{ background: 'rgba(0,0,0,0.6)' }}>
      <div className="flex-1" onClick={onClose} />
      <div className="bg-white rounded-t-3xl overflow-y-auto" style={{ maxHeight: '88vh' }}>
        {/* Header teal */}
        <div className="px-6 pt-7 pb-6" style={{ background: 'linear-gradient(160deg, #00897B, #00695C)' }}>
          <div className="flex justify-end">
            <button onClick={onClose} className="p-1.5 rounded-full" style={{ background: 'rgba(255,255,255,0.2)' }}>
              <X size={18} className="text-white" />
            </button>
          </div>
          <div className="text-center mt-1">
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-3" style={{ background: 'rgba(255,255,255,0.2)' }}>
              <Award size={28} className="text-white" />
            </div>
            <h2 className="text-2xl font-bold text-white" style={{ fontFamily: 'Pacifico, cursive' }}>Bolly Premium</h2>
            <p className="text-sm mt-1.5" style={{ color: 'rgba(255,255,255,0.8)' }}>Tutto il controllo che ti serve, senza pensieri.</p>
          </div>
        </div>

        <div className="px-6 py-6">
          {/* Feature list */}
          <div className="space-y-3 mb-6">
            {FEATURE_PREMIUM.map(f => {
              const Icon = iconMap[f.icon] || Package
              return (
                <div key={f.id} className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ backgroundColor: '#00897B18' }}>
                    <Icon size={17} style={{ color: '#00897B' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-gray-900">{f.label}</p>
                    <p className="text-xs text-gray-400">{f.desc}</p>
                  </div>
                  <Check size={16} style={{ color: '#00897B' }} className="flex-shrink-0" />
                </div>
              )
            })}
          </div>

          {/* Pricing — selezionabile */}
          <div className="space-y-3 mb-6">
            {/* Annuale */}
            <button
              onClick={() => setPianoSelezionato('annuale')}
              className="w-full rounded-2xl p-4 relative text-left transition-all"
              style={{
                border: pianoSelezionato === 'annuale' ? '2px solid #00897B' : '2px solid #E5E7EB',
                background: pianoSelezionato === 'annuale' ? '#00897B08' : 'white'
              }}
            >
              <div className="absolute -top-3 left-1/2 -translate-x-1/2 text-white text-xs font-bold px-3 py-0.5 rounded-full" style={{ background: isEarlyAdopter ? '#D97706' : '#00897B' }}>
                {isEarlyAdopter ? 'Early adopter' : 'Consigliato'}
              </div>
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-2">
                  <div className="w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0" style={{ borderColor: pianoSelezionato === 'annuale' ? '#00897B' : '#D1D5DB' }}>
                    {pianoSelezionato === 'annuale' && <div className="w-2 h-2 rounded-full" style={{ background: '#00897B' }} />}
                  </div>
                  <div>
                    <p className="font-bold text-gray-900">Piano Annuale</p>
                    <p className="text-xs text-gray-500">{risparmioLabel}</p>
                  </div>
                </div>
                <div className="text-right">
                  {isEarlyAdopter && (
                    <p className="text-xs text-gray-400 line-through">€24,99</p>
                  )}
                  <p className="text-xl font-bold text-gray-900">{prezzoAnnuale}<span className="text-sm font-normal text-gray-500">/anno</span></p>
                  <p className="text-xs text-gray-400">{prezzoAnnualeMensile}</p>
                </div>
              </div>
            </button>
            {/* Mensile */}
            <button
              onClick={() => setPianoSelezionato('mensile')}
              className="w-full rounded-2xl p-4 text-left transition-all"
              style={{
                border: pianoSelezionato === 'mensile' ? '2px solid #00897B' : '2px solid #E5E7EB',
                background: pianoSelezionato === 'mensile' ? '#00897B08' : 'white'
              }}
            >
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-2">
                  <div className="w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0" style={{ borderColor: pianoSelezionato === 'mensile' ? '#00897B' : '#D1D5DB' }}>
                    {pianoSelezionato === 'mensile' && <div className="w-2 h-2 rounded-full" style={{ background: '#00897B' }} />}
                  </div>
                  <p className="font-semibold text-gray-900">Piano Mensile</p>
                </div>
                <p className="font-bold text-gray-900">€2,99<span className="text-sm font-normal text-gray-500">/mese</span></p>
              </div>
            </button>
          </div>

          {/* CTA */}
          <button
            className="w-full py-4 rounded-2xl text-white font-bold text-base"
            style={{ background: 'linear-gradient(135deg, #00897B, #00695C)' }}
            onClick={() => {
              // TODO: collegare RevenueCat — passare pianoSelezionato ('annuale'|'mensile')
              alert('Il pagamento sarà disponibile a breve!')
            }}
          >
            {ctaLabel}
          </button>
          <p className="text-center text-xs text-gray-400 mt-3 mb-1">{ctaSubtitle}</p>
          <button onClick={onClose} className="w-full text-center text-sm text-gray-400 py-3">
            Non adesso
          </button>
        </div>
      </div>
    </div>
  )
}

// ============================================================
// TOOLTIP CONTESTUALE — il "?" che spiega ogni schermata
// ============================================================

function TooltipContestuale({ titolo, descrizione, cose = [] }) {
  const [aperto, setAperto] = useState(false)

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setAperto(true) }}
        className="p-1.5 rounded-full text-gray-400 hover:text-bolly-600 hover:bg-bolly-50 active:scale-95 transition-all flex-shrink-0"
        aria-label="Cos'è questa schermata"
        title="Cos'è questa schermata"
      >
        <HelpCircle size={18} />
      </button>

      {aperto && (
        <div className="fixed inset-0 z-[200] flex flex-col" style={{ background: 'rgba(0,0,0,0.6)' }}>
          <div className="flex-1" onClick={() => setAperto(false)} />
          <div className="bg-white rounded-t-3xl overflow-y-auto" style={{ maxHeight: '82vh' }}>
            {/* Header teal */}
            <div className="px-6 pt-6 pb-5" style={{ background: 'linear-gradient(160deg, #00897B, #00695C)' }}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(255,255,255,0.2)' }}>
                    <HelpCircle size={20} className="text-white" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[11px] uppercase tracking-wide" style={{ color: 'rgba(255,255,255,0.7)' }}>Cos'è</p>
                    <h2 className="text-lg font-bold text-white truncate">{titolo}</h2>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAperto(false)}
                  className="p-1.5 rounded-full flex-shrink-0"
                  style={{ background: 'rgba(255,255,255,0.2)' }}
                  aria-label="Chiudi"
                >
                  <X size={16} className="text-white" />
                </button>
              </div>
            </div>

            <div className="px-6 py-5 space-y-4">
              {descrizione && (
                <p className="text-sm text-gray-700 leading-relaxed">{descrizione}</p>
              )}
              {cose.length > 0 && (
                <div className="space-y-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Cosa puoi fare</p>
                  <ul className="space-y-2">
                    {cose.map((c, i) => (
                      <li key={i} className="flex gap-2.5 text-sm text-gray-700 leading-snug">
                        <span className="w-1.5 h-1.5 rounded-full bg-bolly-500 mt-2 flex-shrink-0" />
                        <span>{c}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button
                type="button"
                onClick={() => setAperto(false)}
                className="w-full py-3 rounded-xl bg-bolly-500 text-white font-semibold active:scale-[0.98] transition-transform"
              >
                Ho capito
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ============================================================
// BANNER ATTIVA NOTIFICHE (nudge push per utenti senza subscription)
// ============================================================

function BannerAttivaNotifiche({ session }) {
  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)

  // iOS Safari non-standalone: le Web Push funzionano SOLO se la PWA è
  // installata sulla schermata Home (vincolo Apple da iOS 16.4). Se
  // l'utente è su Safari mobile, dobbiamo mostrare istruzioni install
  // invece di tentare subscribeToPush (che fallirebbe per PushManager assente).
  const isIOS = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent)
  const isStandalone = typeof window !== 'undefined' && (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  )
  const iosNeedsInstall = isIOS && !isStandalone

  useEffect(() => {
    let cancelled = false
    const check = async () => {
      try {
        // Su iOS Safari non-PWA: serviceWorker/PushManager possono esserci o no,
        // ma comunque la sottoscrizione fallirà. Mostriamo banner con CTA diversa.
        if (iosNeedsInstall) {
          // Cooldown 7gg anche qui
          const dismissedAt = localStorage.getItem('bolly_push_nudge_dismissed_at')
          if (dismissedAt) {
            const days = (Date.now() - Number(dismissedAt)) / (1000 * 60 * 60 * 24)
            if (days < 7) { if (!cancelled) setShow(false); return }
          }
          if (!cancelled) {
            setShow(true)
            if (window.posthog) window.posthog.capture('nudge_push_mostrato', { variante: 'ios_install' })
          }
          return
        }

        const subscribed = await isPushSubscribed()
        if (subscribed) { if (!cancelled) setShow(false); return }
        // Se l'utente ha già negato i permessi a livello browser, non insistiamo
        if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
          if (!cancelled) setShow(false); return
        }
        // Cooldown 7gg da ultimo dismiss
        const dismissedAt = localStorage.getItem('bolly_push_nudge_dismissed_at')
        if (dismissedAt) {
          const days = (Date.now() - Number(dismissedAt)) / (1000 * 60 * 60 * 24)
          if (days < 7) { if (!cancelled) setShow(false); return }
        }
        if (!cancelled) {
          setShow(true)
          if (window.posthog) window.posthog.capture('nudge_push_mostrato', { variante: 'standard' })
        }
      } catch {
        if (!cancelled) setShow(false)
      }
    }
    check()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleAttiva = async () => {
    if (loading) return

    // Caso iOS Safari non-installata: mostra istruzioni invece di tentare
    if (iosNeedsInstall) {
      if (window.posthog) window.posthog.capture('nudge_push_install_istruzioni')
      alert(
        'Per ricevere le notifiche su iPhone devi prima installare Bolly:\n\n' +
        '1. Tocca il tasto Condividi (in basso al centro)\n' +
        '2. Scorri e tocca "Aggiungi alla schermata Home"\n' +
        '3. Apri Bolly dall\'icona sulla Home\n' +
        '4. Torna qui e tocca di nuovo "Attiva notifiche"\n\n' +
        'Le notifiche web non funzionano in Safari, solo nelle app installate (vincolo Apple).'
      )
      return
    }

    if (!session?.user?.id) return
    setLoading(true)
    try {
      const ok = await subscribeToPush(session.user.id)
      if (ok) {
        if (window.posthog) window.posthog.capture('push_attivate', { fonte: 'banner_home' })
        setShow(false)
      } else {
        alert('Non è stato possibile attivare le notifiche. Controlla i permessi del browser per questo sito.')
      }
    } catch (e) {
      console.error('Errore attivazione push da banner:', e)
    } finally {
      setLoading(false)
    }
  }

  const handleClose = () => {
    localStorage.setItem('bolly_push_nudge_dismissed_at', String(Date.now()))
    if (window.posthog) window.posthog.capture('nudge_push_chiuso')
    setShow(false)
  }

  if (!show) return null

  const titolo = iosNeedsInstall ? 'Installa Bolly per le notifiche' : 'Attiva le notifiche'
  const sottotitolo = iosNeedsInstall
    ? 'Su iPhone aggiungi Bolly alla Home — tocca per le istruzioni'
    : (loading ? 'Attivazione...' : 'Avvisi su scadenze, split e riepilogo mensile')

  return (
    <div className="w-full rounded-xl bg-gradient-to-r from-teal-50 to-cyan-50 border border-bolly-200 overflow-hidden">
      <div className="flex items-center gap-3 p-3">
        <button
          type="button"
          onClick={handleAttiva}
          disabled={loading}
          className="flex items-center gap-3 flex-1 text-left transition-all active:scale-[0.98] min-w-0"
        >
          <div className="w-9 h-9 rounded-full bg-bolly-500 flex items-center justify-center flex-shrink-0">
            <Bell size={18} className="text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-gray-900">{titolo}</p>
            <p className="text-xs text-gray-500 truncate">{sottotitolo}</p>
          </div>
        </button>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Chiudi"
          className="text-gray-400 hover:text-gray-600 p-1 -mr-1 flex-shrink-0"
        >
          <X size={18} />
        </button>
      </div>
    </div>
  )
}

// ============================================================
// DASHBOARD
// ============================================================

// 28 dic 2026: luce, gas e acqua stanno in alto nella Home, il resto in "Altri contratti"
const UTENZE = ['luce', 'gas', 'acqua']

function Dashboard({ onRefresh, contratti, bollette, spese, onSelectContratto, onNavigate, profile, session, onLogout, onDeleteContratto, onEditContratto, onDeleteSpesa, onEditSpesa, abitazioni, filtroAbitazione, onSetFiltroAbitazione, splits, onSplit, onViewSplit, richiesteCount, splitsRicevuti, salvadanai, versamenti, streakScadenze, contrattiNascosti = 0, onShowPaywall }) {
  const [cardSwipedId, setCardSwipedId] = useState(null)
  const [spesaSwipedId, setSpesaSwipedId] = useState(null)
  const [deletingContratto, setDeletingContratto] = useState(null)
  const [deletingSpesa, setDeletingSpesa] = useState(null)

  // Chiudi i modali di conferma con il tasto Esc
  useEffect(() => {
    if (!deletingContratto && !deletingSpesa) return
    const onKey = (e) => { if (e.key === 'Escape') { setDeletingContratto(null); setDeletingSpesa(null) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [deletingContratto, deletingSpesa])

  // Filtra contratti per abitazione selezionata
  const contrattiFiltrati = useMemo(() => {
    if (!filtroAbitazione) return contratti
    return contratti.filter(c => c.abitazione_id === filtroAbitazione)
  }, [contratti, filtroAbitazione])

  const utenze = contrattiFiltrati
    .filter(c => UTENZE.includes(c.categoria))
    .sort((a, b) => UTENZE.indexOf(a.categoria) - UTENZE.indexOf(b.categoria))
  const altriContratti = contrattiFiltrati.filter(c => !UTENZE.includes(c.categoria))

  // Utenze che l'utente ha detto di non avere (X sull'invito): restano nascoste su questo dispositivo
  const [utenzeNascoste, setUtenzeNascoste] = useState(() => {
    try { return JSON.parse(localStorage.getItem('bolly_utenze_nascoste')) || [] } catch (e) { return [] }
  })
  const utenzeMancanti = UTENZE.filter(u => !utenzeNascoste.includes(u) && !contratti.some(c => c.categoria === u))
  // Senza contratti: da computer si vedono tutti gli inviti, sul telefono resta "Aggiungi il tuo primo contratto"
  const invitiSoloPc = contratti.length === 0 && utenzeMancanti.length > 0
  const inviti = !invitiSoloPc && utenzeMancanti.includes('luce') ? ['luce'] : utenzeMancanti
  const nascondiUtenza = (categoria) => {
    const nuove = [...utenzeNascoste, categoria]
    setUtenzeNascoste(nuove)
    try { localStorage.setItem('bolly_utenze_nascoste', JSON.stringify(nuove)) } catch (e) {}
    track('invito_utenza_chiuso', { categoria })
  }

  // Filtra bollette in base ai contratti filtrati
  const contrattiFiltratiIds = useMemo(() => new Set(contrattiFiltrati.map(c => c.id)), [contrattiFiltrati])
  const bolletteFiltrate = useMemo(() => {
    if (!filtroAbitazione) return bollette
    return bollette.filter(b => contrattiFiltratiIds.has(b.contratto_id))
  }, [bollette, filtroAbitazione, contrattiFiltratiIds])

  const bolletteProssime = useMemo(() => {
    return bolletteFiltrate
      .filter(b => !b.pagata && b.stato_elaborazione !== 'errore_parsing' && b.stato_elaborazione !== 'orfana' && b.stato_elaborazione !== 'incompleta' && b.stato_elaborazione !== 'comunicazione')
      .map(b => { const ct = contrattiFiltrati.find(c => c.id === b.contratto_id); return { ...b, contratto: ct, stato: getStatoBolletta(b, ct) } })
      .filter(b => b.contratto)
      .filter(b => b.scadenza)
      .filter(b => b.stato === 'da_pagare' || b.stato === 'in_scadenza')
      .sort((a, b) => new Date(a.scadenza) - new Date(b.scadenza))
  }, [bolletteFiltrate, contrattiFiltrati])

  const bolletteOrfaneCount = useMemo(() =>
    bollette.filter(b => ['errore_parsing', 'orfana', 'incompleta'].includes(b.stato_elaborazione)).length
  , [bollette])

  const totaleMesseCorrente = useMemo(() => {
    const now = new Date()
    return bolletteFiltrate
      .filter(b => { const d = new Date(b.scadenza); return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear() })
      .reduce((s, b) => s + Number(b.importo), 0)
  }, [bolletteFiltrate])

  const totaleDaPagare = useMemo(() =>
    bolletteFiltrate.filter(b => !b.pagata).reduce((s, b) => s + Number(b.importo), 0)
  , [bolletteFiltrate])

  const totaleSpeseMese = useMemo(() => {
    const now = new Date()
    return (spese || []).filter(s => {
      if (s.tipo === 'entrata') return false
      const d = new Date(s.data)
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()
    }).reduce((s, sp) => s + Number(sp.importo || 0), 0)
  }, [spese])

  const totaleEntrateMese = useMemo(() => {
    const now = new Date()
    return (spese || []).filter(s => {
      if (s.tipo !== 'entrata') return false
      const d = new Date(s.data)
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()
    }).reduce((s, sp) => s + Number(sp.importo || 0), 0)
  }, [spese])

  const totaleRicorrentiMensili = useMemo(() => {
    return contrattiFiltrati.filter(c => c.ricorrente).reduce((sum, c) => {
      const imp = Number(c.importo_ricorrente) || 0
      if (c.frequenza === 'mensile') return sum + imp
      if (c.frequenza === 'bimestrale') return sum + imp / 2
      if (c.frequenza === 'trimestrale') return sum + imp / 3
      if (c.frequenza === 'semestrale') return sum + imp / 6
      if (c.frequenza === 'annuale') return sum + imp / 12
      return sum
    }, 0)
  }, [contrattiFiltrati])

  // 6 nov 2026: una regola sola con push ed etichetta. Mostra le bollette non pagate con aumento_pct
  // (calcolato dal database: +30% o più sulla media delle ultime 3 bollette vere). Prima: +5% sulla precedente.
  const alertTrend = useMemo(() => {
    const alerts = []
    contrattiFiltrati.forEach(c => {
      const conAumento = bolletteFiltrate
        .filter(b => b.contratto_id === c.id && b.aumento_pct && !b.pagata)
        .sort((a, b) => new Date(b.scadenza) - new Date(a.scadenza))
      if (!conAumento.length) return
      alerts.push({
        contratto: c,
        variazione: conAumento[0].aumento_pct,
        ultima: Number(conAumento[0].importo),
        categoria: getCategoria(c.categoria)
      })
    })
    return alerts.sort((a, b) => Number(b.variazione) - Number(a.variazione))
  }, [contrattiFiltrati, bolletteFiltrate])

  const rigaContratto = (c) => {
    const nonPagate = bolletteFiltrate.filter(b => b.contratto_id === c.id && !b.pagata).length
    const totalBollette = bolletteFiltrate.filter(b => b.contratto_id === c.id).length
    // Le bollette arrivano già ordinate dalla scadenza più recente. Le stime automatiche non contano.
    const ultima = UTENZE.includes(c.categoria) && bolletteFiltrate.find(b => b.contratto_id === c.id && b.importo && b.scadenza && b.fonte !== 'ricorrente_auto')
    const abitazione = abitazioni?.find(ab => ab.id === c.abitazione_id)
    return (
      <SwipeableContratto
        key={c.id}
        isOpen={cardSwipedId === c.id}
        onOpen={() => setCardSwipedId(c.id)}
        onClose={() => setCardSwipedId(null)}
        onClick={() => onSelectContratto(c.id)}
        onEdit={() => { setCardSwipedId(null); onEditContratto(c) }}
        onDelete={() => { setCardSwipedId(null); setDeletingContratto({ contratto: c, numBollette: totalBollette }) }}
      >
        <div className="flex items-center gap-3 p-4">
          <CategoriaIcon categoriaId={c.categoria} />
          <div className="flex-1 min-w-0">
            <p className="font-medium text-gray-900 truncate">{c.fornitore}</p>
            <p className="text-sm text-gray-500">
              {getCategoria(c.categoria).label}{!ultima && <>
                {' · '}{c.domiciliazione ? 'Domiciliato' : 'Pagamento manuale'}
                {c.ricorrente && ` · ${formatEuro(c.importo_ricorrente)}/${{ mensile: 'mese', bimestrale: '2 mesi', trimestrale: 'trim.', semestrale: '6 mesi', annuale: 'anno' }[c.frequenza] || c.frequenza}`}
              </>}
            </p>
            {abitazione && !filtroAbitazione && (
              <span className="inline-flex items-center gap-1 mt-1 text-xs text-bolly-600 bg-bolly-50 px-2 py-0.5 rounded-full">
                {(() => { const AbIcon = getIconaAbitazione(abitazione.icona).icon; return <AbIcon size={10} /> })()}
                {abitazione.nome}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {ultima && (
              <div className="text-right">
                <p className="font-semibold text-gray-900">{formatEuro(ultima.importo)}</p>
                <p className="text-xs text-gray-500">ultima bolletta</p>
              </div>
            )}
            {c.ricorrente && <Repeat size={14} className="text-bolly-500" />}
            {nonPagate > 0 && <span className="bg-red-100 text-red-700 text-xs font-medium px-2 py-0.5 rounded-full">{nonPagate}</span>}
            <ChevronRight size={18} className="text-gray-400" />
          </div>
        </div>
      </SwipeableContratto>
    )
  }

  return (
    <div className="space-y-6 pb-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 min-w-0">
          <h1 className="text-2xl font-bold text-gray-900 truncate">Ciao {profile?.nome || 'utente'}</h1>
          <TooltipContestuale
            titolo="Home"
            descrizione="Da qui tieni d'occhio le tue spese del mese in corso: bollette, ricorrenti e spese di tutti i giorni."
            cose={[
              "In alto vedi i totali: spese del mese, da pagare, entrate e uscite",
              "La sezione Prossime scadenze mostra le bollette in arrivo",
              "Per modificare o eliminare un contratto, aprilo (dal telefono puoi anche scorrere la card a sinistra)",
              "Filtra per abitazione se ne hai più di una",
              "Tocca la fiammella in alto per vedere streak e traguardi"
            ]}
          />
        </div>
        <div className="flex items-center gap-1">
          {streakScadenze && streakScadenze.valore_corrente > 0 && (
            <button
              onClick={() => onNavigate('traguardi')}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-amber-50 border border-amber-200 active:scale-95 transition-transform"
              title="I miei traguardi"
            >
              <Flame size={16} className="text-amber-600" />
              <span className="text-sm font-semibold text-amber-700">{streakScadenze.valore_corrente}</span>
            </button>
          )}
          <button onClick={() => onNavigate('menu')} aria-label="Apri menu" className="relative p-2 rounded-xl hover:bg-gray-100 text-gray-500">
            <Menu size={22} aria-hidden="true" />
            {richiesteCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 bg-red-500 rounded-full" />
            )}
          </button>
        </div>
      </div>

      <DaCancellare contratti={contratti} onRefresh={onRefresh} />

      {/* Nudge attiva notifiche push (solo se subscription assente) */}
      <BannerAttivaNotifiche session={session} />

      {/* Banner richieste amicizia */}
      {richiesteCount > 0 && (
        <button
          onClick={() => onNavigate('amici')}
          className="w-full flex items-center gap-3 p-3 rounded-xl bg-gradient-to-r from-social-50 to-social-100 border border-social-200 transition-transform active:scale-[0.98]"
        >
          <div className="w-9 h-9 rounded-full bg-social-500 flex items-center justify-center flex-shrink-0">
            <UserPlus size={18} className="text-white" />
          </div>
          <div className="flex-1 text-left">
            <p className="text-sm font-semibold text-gray-900">
              {richiesteCount === 1 ? 'Hai una richiesta di amicizia' : `Hai ${richiesteCount} richieste di amicizia`}
            </p>
            <p className="text-xs text-gray-500">Tocca per vedere</p>
          </div>
          <ChevronRight size={18} className="text-gray-400" />
        </button>
      )}

      {/* Banner split ricevuti da saldare */}
      {(() => {
        const nonPagati = splitsRicevuti?.filter(s => !s.mio_pagato) || []
        if (nonPagati.length === 0) return null
        const totale = nonPagati.reduce((sum, s) => sum + Number(s.mia_parte), 0)
        return (
          <button
            onClick={() => onNavigate('splits-ricevuti')}
            className="w-full flex items-center gap-3 p-3 rounded-xl bg-gradient-to-r from-orange-50 to-amber-50 border border-orange-200 transition-transform active:scale-[0.98]"
          >
            <div className="w-9 h-9 rounded-full bg-orange-500 flex items-center justify-center flex-shrink-0">
              <CircleDollarSign size={18} className="text-white" />
            </div>
            <div className="flex-1 text-left">
              <p className="text-sm font-semibold text-gray-900">
                {nonPagati.length === 1 ? 'Hai uno split da saldare' : `Hai ${nonPagati.length} split da saldare`}
              </p>
              <p className="text-xs text-gray-500">Totale: {formatEuro(totale)}</p>
            </div>
            <ChevronRight size={18} className="text-gray-400" />
          </button>
        )
      })()}

      {/* Filtro abitazione */}
      {abitazioni && abitazioni.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-hide">
          <button
            onClick={() => onSetFiltroAbitazione(null)}
            className={`flex-shrink-0 py-1.5 px-3 rounded-full text-xs font-medium border transition-colors ${!filtroAbitazione ? 'bg-bolly-500 border-bolly-500 text-white' : 'border-gray-200 text-gray-600 bg-white'}`}
          >
            Tutte
          </button>
          {abitazioni.map(ab => {
            const iconInfo = getIconaAbitazione(ab.icona)
            const AbIcon = iconInfo.icon
            return (
              <button
                key={ab.id}
                onClick={() => onSetFiltroAbitazione(filtroAbitazione === ab.id ? null : ab.id)}
                className={`flex-shrink-0 py-1.5 px-3 rounded-full text-xs font-medium border transition-colors flex items-center gap-1.5 ${filtroAbitazione === ab.id ? 'bg-bolly-500 border-bolly-500 text-white' : 'border-gray-200 text-gray-600 bg-white'}`}
              >
                <AbIcon size={12} />
                {ab.nome}
              </button>
            )
          })}
        </div>
      )}

      <h2 className="text-lg font-semibold text-gray-900">Riepilogo di questo mese</h2>

      {bolletteOrfaneCount > 0 && (
        <Card className="p-4 bg-amber-50 border-amber-200" onClick={() => onNavigate('bollette-orfane')}>
          <div className="flex items-center gap-3">
            <AlertTriangle size={22} className="text-amber-500 flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-amber-900">
                Hai {bolletteOrfaneCount} {bolletteOrfaneCount === 1 ? 'bolletta' : 'bollette'} da sistemare
              </p>
              <p className="text-xs text-amber-700 mt-0.5">Completa i dati mancanti o associa a un contratto</p>
            </div>
            <ChevronRight size={18} className="text-amber-400" />
          </div>
        </Card>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="p-4 lg:bg-bolly-600 lg:border-bolly-600">
          <p className="text-xs text-gray-500 lg:text-white uppercase tracking-wide">Spese totali</p>
          <p className="text-xl font-bold text-gray-900 lg:text-white mt-1">{formatEuro(totaleMesseCorrente + totaleSpeseMese)}</p>
        </Card>
        <Card className="p-4 lg:bg-corallo-100 lg:border-corallo-100">
          <p className="text-xs text-gray-500 lg:text-gray-800 uppercase tracking-wide">Da pagare</p>
          <p className="text-xl font-bold text-corallo-600 lg:text-corallo-900 mt-1">{formatEuro(totaleDaPagare)}</p>
        </Card>
        <Card className="p-4 lg:bg-bolly-100 lg:border-bolly-100">
          <p className="text-xs text-gray-500 lg:text-bolly-900 uppercase tracking-wide">Spese fisse</p>
          <div className="flex items-center gap-1.5 mt-1">
            <Repeat size={14} className="text-bolly-500 lg:text-bolly-900" />
            <p className="text-xl font-bold text-gray-900 lg:text-bolly-900">{formatEuro(totaleRicorrentiMensili)}</p>
          </div>
        </Card>
        <Card className="p-4 lg:bg-amber-200 lg:border-amber-200">
          <p className="text-xs text-gray-500 lg:text-amber-900 uppercase tracking-wide">Prossima scadenza</p>
          <p className="text-base font-bold text-amber-600 lg:text-amber-900 mt-1">
            {bolletteProssime.length > 0 ? formatData(bolletteProssime[0].scadenza) : '—'}
          </p>
        </Card>
      </div>

      {totaleEntrateMese > 0 && (() => {
        const totaleUscite = totaleMesseCorrente + totaleSpeseMese
        const bilancio = totaleEntrateMese - totaleUscite
        return (
          <Card className={`p-4 ${bilancio >= 0 ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${bilancio >= 0 ? 'bg-green-100' : 'bg-red-100'}`}>
                  <TrendingUp size={20} className={`${bilancio >= 0 ? 'text-green-600' : 'text-red-500'} ${bilancio < 0 ? 'rotate-180' : ''}`} />
                </div>
                <div>
                  <p className={`text-xs font-medium ${bilancio >= 0 ? 'text-green-600' : 'text-red-600'}`}>Bilancio del mese</p>
                  <p className={`text-lg font-bold ${bilancio >= 0 ? 'text-green-700' : 'text-red-700'}`}>{bilancio >= 0 ? '+' : ''}{formatEuro(bilancio)}</p>
                </div>
              </div>
              <div className="text-right">
                <p className="text-xs text-green-600">Entrate: +{formatEuro(totaleEntrateMese)}</p>
                <p className="text-xs text-red-600 mt-0.5">Uscite: -{formatEuro(totaleUscite)}</p>
              </div>
            </div>
          </Card>
        )
      })()}

      {/* Alert andamento costi */}
      {alertTrend.length > 0 && (
        <div className="space-y-2">
          {alertTrend.map(a => (
            <Card key={a.contratto.id} className="p-4 bg-corallo-50 border-corallo-200" onClick={() => onSelectContratto(a.contratto.id)}>
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-corallo-100">
                  <TrendingUp size={20} className="text-corallo-500" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-corallo-900">
                    {a.contratto.fornitore}: +{a.variazione}%
                  </p>
                  <p className="text-xs text-corallo-700 mt-0.5">
                    Bolletta da {formatEuro(a.ultima)}, più alta della media delle ultime 3. Controlla se è un conguaglio.
                  </p>
                </div>
                <ChevronRight size={18} className="text-corallo-400" />
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Telefono: una colonna, nell'ordine dato dalle classi order-*. Computer: due colonne affiancate. */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start">
      <div className="contents lg:block lg:space-y-6">
      {/* Luce, gas e acqua */}
      {(utenze.length > 0 || inviti.length > 0) && (
        <div className={`order-1 ${invitiSoloPc ? 'hidden lg:block' : ''}`}>
          <h2 className="text-lg font-semibold text-gray-900 mb-3">Luce, gas e acqua</h2>
          <div className="space-y-2">
            {utenze.map(rigaContratto)}
            {inviti.map(u => (
              <div key={u} className="flex items-center rounded-2xl border border-dashed border-bolly-300 bg-white/60 text-bolly-700">
                <button onClick={() => onNavigate(`aggiungi-${u}`)} className="flex-1 flex items-center gap-2 pl-4 py-3 text-sm font-medium text-left">
                  <Plus size={16} aria-hidden="true" /> Aggiungi {{ luce: 'la luce', gas: 'il gas', acqua: "l'acqua" }[u]}
                </button>
                <button onClick={() => nascondiUtenza(u)} aria-label={`Non proporre più: ${u}`} className="p-3 text-gray-500">
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Contratti */}
      {(altriContratti.length > 0 || contrattiFiltrati.length === 0 || contrattiNascosti > 0) && <div className={`order-4 ${invitiSoloPc ? 'lg:hidden' : ''}`}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-semibold text-gray-900">{contrattiFiltrati.length > 0 && (utenze.length > 0 || inviti.length > 0) ? 'Altri contratti' : 'I tuoi contratti'}</h2>
        </div>
        <div className="space-y-2">
          {altriContratti.map(rigaContratto)}
          {contrattiFiltrati.length === 0 && (
            <Card className="p-8 text-center" onClick={filtroAbitazione ? () => onSetFiltroAbitazione(null) : () => onNavigate('aggiungi-contratto')}>
              <Plus size={32} className="text-gray-300 mx-auto mb-2" />
              <p className="text-gray-400">{filtroAbitazione ? 'Nessun contratto per questa abitazione' : 'Aggiungi il tuo primo contratto'}</p>
            </Card>
          )}
          {contrattiNascosti > 0 && (
            <button
              onClick={onShowPaywall}
              className="w-full flex items-center gap-3 p-4 rounded-2xl border border-dashed border-gray-300 hover:border-bolly-400 transition-colors"
              style={{ background: '#00897B08' }}
            >
              <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: '#00897B18' }}>
                <Lock size={17} style={{ color: '#00897B' }} />
              </div>
              <div className="flex-1 text-left">
                <p className="text-sm font-semibold" style={{ color: '#00695C' }}>
                  {contrattiNascosti} {contrattiNascosti === 1 ? 'contratto nascosto' : 'contratti nascosti'}
                </p>
                <p className="text-xs text-gray-400">Passa a Premium per vederli tutti</p>
              </div>
              <ChevronRight size={16} className="text-gray-400 flex-shrink-0" />
            </button>
          )}
        </div>
      </div>}
      </div>

      <div className="contents lg:block lg:space-y-6">
      {/* Prossime scadenze */}
      <div className="order-3">
        <h2 className="text-lg font-semibold text-gray-900 mb-3">Prossime scadenze</h2>
        <div className="space-y-2">
          {bolletteProssime.length === 0 && <p className="text-gray-400 text-sm text-center py-6">Nessuna bolletta in sospeso</p>}
          {bolletteProssime.slice(0, 5).map(b => (
            <Card key={b.id} className="p-4" onClick={() => b.contratto && onSelectContratto(b.contratto.id)}>
              <div className="flex items-center gap-3">
                <CategoriaIcon categoriaId={b.contratto?.categoria || 'altro'} />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-gray-900 truncate">
                    {b.contratto?.fornitore || b.descrizione_libera || 'Pagamento'}
                  </p>
                  <p className="text-sm text-gray-500">{b.scadenza ? `Scade il ${formatData(b.scadenza)}` : 'Scadenza non disponibile'}</p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    {(b.contratto?.domiciliazione || b.metodo_pagamento === 'rid') ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700 bg-green-50 px-2 py-0.5 rounded-full">
                          <span className="w-1.5 h-1.5 bg-green-500 rounded-full" /> Domiciliata
                        </span>
                      ) : (b.contratto || b.metodo_pagamento) && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full">
                          <span className="w-1.5 h-1.5 bg-amber-500 rounded-full" /> Da pagare manualmente
                        </span>
                      )}
                    <FonteBadge fonte={b.fonte} />
                    <AumentoBadge pct={b.aumento_pct} />
                    {b.pdf_url && (
                      <a
                        href={b.pdf_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={e => apriPdf(e, b.pdf_url)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-bolly-700 bg-bolly-50 border border-bolly-200 px-2 py-0.5 rounded-full hover:bg-bolly-100"
                        title="Apri PDF"
                      >
                        <ExternalLink size={10} /> PDF
                      </a>
                    )}
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-semibold text-gray-900">{formatEuro(b.importo)}</p>
                  <Badge stato={b.stato} />
                </div>
              </div>
            </Card>
          ))}
        </div>
      </div>

      {/* Widget salvadanai */}
      {(() => {
        const attivi = (salvadanai || []).filter(s => !s.archiviato)
        if (attivi.length === 0) return null
        const getTot = (id) => (versamenti || []).filter(v => v.salvadanaio_id === id).reduce((s, v) => s + Number(v.importo), 0)
        const totaleRisparmiato = attivi.reduce((s, sal) => s + getTot(sal.id), 0)
        return (
          <Card className="order-2 p-4 active:scale-[0.98] transition-transform" onClick={() => onNavigate('salvadanai')}>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <PiggyBank size={18} className="text-amber-600" />
                <p className="font-semibold text-gray-900 text-sm">I tuoi salvadanai</p>
              </div>
              <p className="text-sm font-bold text-amber-600">{formatEuro(totaleRisparmiato)}</p>
            </div>
            <div className="space-y-2.5">
              {attivi.slice(0, 3).map(s => {
                const tot = getTot(s.id)
                const perc = Math.min(100, Math.round((tot / Number(s.obiettivo)) * 100))
                const done = tot >= Number(s.obiettivo)
                return (
                  <div key={s.id} className="flex items-center gap-2.5">
                    <span className="text-base flex-shrink-0">{s.icona}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-0.5">
                        <p className="text-xs font-medium text-gray-700 truncate">{s.nome}</p>
                        <p className="text-xs text-gray-400 flex-shrink-0">{formatEuro(tot)}/{formatEuro(s.obiettivo)}</p>
                      </div>
                      <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full ${done ? 'bg-green-500' : 'bg-amber-500'}`} style={{ width: `${perc}%` }} />
                      </div>
                    </div>
                  </div>
                )
              })}
              {attivi.length > 3 && <p className="text-xs text-gray-400 text-center">+{attivi.length - 3} {attivi.length - 3 === 1 ? 'altro' : 'altri'}</p>}
            </div>
          </Card>
        )
      })()}

      {/* Spese e entrate recenti */}
      {(() => {
        const now = new Date()
        const soloSpeseMese = spese.filter(s => {
          if (s.tipo === 'entrata') return false
          const d = new Date(s.data)
          return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()
        })
        const totaleSpeseDelMese = soloSpeseMese.reduce((sum, s) => sum + Number(s.importo), 0)
        const entrateDelMese = spese.filter(s => {
          if (s.tipo !== 'entrata') return false
          const d = new Date(s.data)
          return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()
        })
        const totaleEntrateDelMese = entrateDelMese.reduce((sum, s) => sum + Number(s.importo), 0)
        const ultime5 = spese.slice(0, 5)
        const SpesaIconMap = { ShoppingCart, Car, Gamepad2, Heart, Home, Shirt, UtensilsCrossed, Split, MoreHorizontal }
        const EntrataIconMap = { Banknote, Home, RotateCcw, Gift, Landmark, MoreHorizontal }
        if (spese.length === 0) return null
        return (
          <div className="order-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-semibold text-gray-900">Movimenti recenti</h2>
              <button onClick={() => onNavigate('spese-lista')} className="text-sm font-medium text-bolly-500">Vedi tutti</button>
            </div>
            <Card className="p-4">
              <div className="flex items-center justify-between mb-3 pb-3 border-b border-gray-100">
                <div>
                  <p className="text-xs text-gray-500 uppercase tracking-wide">Spese di {MESI_BREVI[now.getMonth()]}</p>
                  <p className="text-xl font-bold text-gray-900 mt-0.5">{formatEuro(totaleSpeseDelMese)}</p>
                </div>
                {totaleEntrateDelMese > 0 && (
                  <div>
                    <p className="text-xs text-gray-500 uppercase tracking-wide text-right">Entrate</p>
                    <p className="text-xl font-bold text-green-600 mt-0.5">+{formatEuro(totaleEntrateDelMese)}</p>
                  </div>
                )}
                {totaleEntrateDelMese === 0 && (
                  <div className="w-10 h-10 bg-social-100 rounded-xl flex items-center justify-center">
                    <Wallet size={20} className="text-social-600" />
                  </div>
                )}
              </div>
              <div className="space-y-2.5">
                {ultime5.map(s => {
                  const isEntrata = s.tipo === 'entrata'
                  const cat = isEntrata ? getCategoriaEntrata(s.categoria) : getCategoriaSpesa(s.categoria)
                  const Icon = isEntrata ? (EntrataIconMap[cat.icon] || Package) : (SpesaIconMap[cat.icon] || Package)
                  const spesaSplit = splits?.find(sp => sp.tipo === 'spesa' && sp.riferimento_id === s.id)
                  return (
                    <SwipeableSpesa
                      key={s.id}
                      isOpen={spesaSwipedId === s.id}
                      onOpen={() => setSpesaSwipedId(s.id)}
                      onClose={() => setSpesaSwipedId(null)}
                      onEdit={() => { setSpesaSwipedId(null); onEditSpesa(s) }}
                      onDelete={() => { setSpesaSwipedId(null); setDeletingSpesa(s) }}
                    >
                      <div className="flex items-center gap-3 py-2">
                        <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                          <Icon size={16} style={{ color: cat.color }} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="text-sm font-medium text-gray-900 truncate">{s.descrizione || cat.label}</p>
                            {spesaSplit && (
                              <button onClick={(e) => { e.stopPropagation(); onViewSplit(spesaSplit.id) }} className="flex-shrink-0">
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-medium bg-social-100 text-social-700">
                                  <Split size={10} /> Split
                                </span>
                              </button>
                            )}
                          </div>
                          <p className="text-xs text-gray-400">{formatData(s.data)}</p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!isEntrata && !spesaSplit && (
                            <button onClick={(e) => { e.stopPropagation(); onSplit({ tipo: 'spesa', id: s.id, importo: s.importo, descrizione: s.descrizione || cat.label }) }} aria-label="Dividi la spesa" className="p-1 rounded-lg hover:bg-social-50 text-gray-300 hover:text-social-500">
                              <Split size={14} aria-hidden="true" />
                            </button>
                          )}
                          <p className={`text-sm font-semibold ${isEntrata ? 'text-green-600' : 'text-gray-900'}`}>{isEntrata ? '+' : ''}{formatEuro(s.importo)}</p>
                          {/* Da computer: con il mouse non si può trascinare la riga */}
                          <button onClick={() => onEditSpesa(s)} title="Modifica" aria-label={`Modifica ${s.descrizione || cat.label}`} className="hidden lg:block p-1 rounded-lg text-bolly-600 hover:bg-bolly-50">
                            <Pencil size={14} aria-hidden="true" />
                          </button>
                          <button onClick={() => setDeletingSpesa(s)} title="Elimina" aria-label={`Elimina ${s.descrizione || cat.label}`} className="hidden lg:block p-1 rounded-lg text-red-600 hover:bg-red-50">
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </SwipeableSpesa>
                  )
                })}
              </div>
            </Card>
          </div>
        )
      })()}
      </div>
      </div>

      {deletingContratto && (
        <div className="!m-0 fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setDeletingContratto(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="del-contratto-title" className="bg-white rounded-2xl p-5 max-w-sm w-full space-y-3" onClick={e => e.stopPropagation()}>
            <p id="del-contratto-title" className="font-semibold text-gray-900">Eliminare il contratto?</p>
            <p className="text-sm text-gray-600">
              {deletingContratto.numBollette > 0
                ? `Verranno eliminate anche ${deletingContratto.numBollette === 1 ? 'la bolletta collegata' : `le ${deletingContratto.numBollette} bollette collegate`}. Questa azione non si può annullare.`
                : 'Questa azione non si può annullare.'}
            </p>
            <div className="flex gap-2 pt-1">
              <button autoFocus onClick={() => setDeletingContratto(null)} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
              <button onClick={() => { onDeleteContratto(deletingContratto.contratto.id); setDeletingContratto(null) }} className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-medium">Elimina</button>
            </div>
          </div>
        </div>
      )}

      {deletingSpesa && (
        <div className="!m-0 fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setDeletingSpesa(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="del-spesa-title" className="bg-white rounded-2xl p-5 max-w-sm w-full space-y-3" onClick={e => e.stopPropagation()}>
            <p id="del-spesa-title" className="font-semibold text-gray-900">Eliminare la spesa?</p>
            <p className="text-sm text-gray-600">
              {deletingSpesa.descrizione || getCategoriaSpesa(deletingSpesa.categoria).label} — {formatEuro(deletingSpesa.importo)}. Questa azione non si può annullare.
            </p>
            <div className="flex gap-2 pt-1">
              <button autoFocus onClick={() => setDeletingSpesa(null)} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
              <button onClick={() => { onDeleteSpesa(deletingSpesa.id); setDeletingSpesa(null) }} className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-medium">Elimina</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const MESI_BREVI = ['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic']

// ============================================================
// DETTAGLIO CONTRATTO
// ============================================================

function DettaglioContratto({ contratto, bollette, onBack, onAggiungiBolletta, onTogglePagata, onDeleteContratto, onEditContratto, onDeleteBolletta, abitazioni, splits, onSplit, onViewSplit }) {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deletingBollettaId, setDeletingBollettaId] = useState(null)
  useEffect(() => {
    if (!showDeleteConfirm) return
    const onKey = (e) => { if (e.key === 'Escape') setShowDeleteConfirm(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showDeleteConfirm])
  const bolletteOrdinate = useMemo(() => [...bollette].sort((a, b) => new Date(b.periodo) - new Date(a.periodo)), [bollette])
  const chartData = useMemo(() =>
    [...bollette].filter(b => b.periodo).sort((a, b) => new Date(a.periodo) - new Date(b.periodo)).map(b => ({ periodo: formatPeriodo(b.periodo), importo: Number(b.importo) }))
  , [bollette])
  const chartDataConsumi = useMemo(() =>
    [...bollette].filter(b => b.periodo && b.consumo).sort((a, b) => new Date(a.periodo) - new Date(b.periodo)).map(b => {
      const consumo = Number(b.consumo)
      const costoUnitario = consumo > 0 && (b.costo_energia || b.importo) ? Number(((b.costo_energia ? Number(b.costo_energia) : Number(b.importo)) / consumo).toFixed(4)) : null
      return { periodo: formatPeriodo(b.periodo), consumo, costoUnitario, unita: b.unita_misura }
    })
  , [bollette])
  const unitaConsumi = chartDataConsumi.length > 0 ? chartDataConsumi[0].unita : ''
  const cat = getCategoria(contratto.categoria)
  const categorieList = Array.isArray(contratto.categorie) && contratto.categorie.length > 0
    ? contratto.categorie
    : (contratto.categoria ? [contratto.categoria] : [])
  const portaleUrl = PORTALI_PAGAMENTO[contratto.fornitore]

  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
      <div className="flex items-center gap-3 lg:col-span-2">
        <button onClick={onBack} aria-label="Indietro" className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" aria-hidden="true" /></button>
        <CategoriaIcon categoriaId={contratto.categoria} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <h1 className="text-xl font-bold text-gray-900 truncate">{contratto.fornitore}</h1>
            <TooltipContestuale
              titolo="Dettaglio contratto"
              descrizione="Tutto quello che riguarda questo contratto: bollette ricevute, importi, scadenze e consumi."
              cose={[
                "Tocca + per aggiungere una bolletta (manuale o caricando il PDF)",
                "Spunta una bolletta come pagata o riapri lo stato",
                "Per luce/gas/acqua vedi anche consumi e spesa unitaria",
                "Modifica il contratto (categoria, frequenza, importo) o eliminalo dal menu in alto",
                "Tocca un PDF per aprirlo a schermo intero"
              ]}
            />
          </div>
          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
            {categorieList.map(catId => (
              <span key={catId} className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-bolly-50 text-bolly-700 border border-bolly-200">
                {getCategoria(catId).label}
              </span>
            ))}
            {contratto.codice && <span className="text-xs text-gray-500">· {contratto.codice}</span>}
            {(() => {
              const ab = abitazioni?.find(a => a.id === contratto.abitazione_id)
              if (!ab) return null
              const AbIcon = getIconaAbitazione(ab.icona).icon
              return (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-bolly-50 text-bolly-600 border border-bolly-100">
                  <AbIcon size={10} aria-hidden="true" />
                  {ab.nome}
                </span>
              )
            })()}
          </div>
        </div>
        <button onClick={() => onEditContratto(contratto)} aria-label="Modifica contratto" className="p-2 rounded-xl hover:bg-gray-100 text-gray-400"><Pencil size={20} aria-hidden="true" /></button>
        <button onClick={() => setShowDeleteConfirm(true)} aria-label="Elimina contratto" className="p-2 rounded-xl hover:bg-red-50 text-gray-400"><Trash2 size={20} aria-hidden="true" /></button>
      </div>

      {showDeleteConfirm && (
        <div className="!m-0 fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setShowDeleteConfirm(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="del-contratto-dett-title" className="bg-white rounded-2xl p-5 max-w-sm w-full space-y-3" onClick={e => e.stopPropagation()}>
            <p id="del-contratto-dett-title" className="font-medium text-gray-900">Eliminare questo contratto?</p>
            <p className="text-sm text-gray-500">
              {bollette.length > 0
                ? `Verranno eliminate anche ${bollette.length === 1 ? 'la bolletta collegata' : `le ${bollette.length} bollette collegate`}. Questa azione non si può annullare.`
                : 'Questa azione non si può annullare.'}
            </p>
            <div className="flex gap-2">
              <button autoFocus onClick={() => setShowDeleteConfirm(false)} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
              <button onClick={() => onDeleteContratto(contratto.id)} className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-medium">Elimina</button>
            </div>
          </div>
        </div>
      )}

      <div className="contents lg:block lg:space-y-6 lg:order-2">
      {!contratto.domiciliazione && portaleUrl && (
        <a href={portaleUrl} target="_blank" rel="noopener noreferrer" className="block">
          <Card className="p-4 bg-bolly-50 border-bolly-200">
            <div className="flex items-center gap-3">
              <ExternalLink size={20} className="text-bolly-500" aria-hidden="true" />
              <div className="flex-1">
                <p className="font-medium text-bolly-700">Vai al portale per pagare</p>
                <p className="text-xs text-bolly-500 mt-0.5">Apri l'area clienti di {contratto.fornitore}</p>
              </div>
              <ChevronRight size={18} className="text-bolly-300" aria-hidden="true" />
            </div>
          </Card>
        </a>
      )}

      <Card className="p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div><p className="text-gray-500">Intestatario</p><p className="font-medium">{contratto.intestatario}</p></div>
          <div><p className="text-gray-500">Ricezione</p><p className="font-medium capitalize">{contratto.metodo_ricezione || '—'}</p></div>
          <div><p className="text-gray-500">Domiciliazione</p><p className="font-medium">{contratto.domiciliazione ? 'Attiva' : 'No'}</p></div>
          <div><p className="text-gray-500">Attivo dal</p><p className="font-medium">{contratto.data_inizio ? formatData(contratto.data_inizio) : '—'}</p></div>
          {contratto.data_fine && (
            <div><p className="text-gray-500">{contratto.categoria === 'finanziamento' ? 'Fine finanziamento' : 'Scadenza contratto'}</p><p className="font-medium text-amber-600">{formatData(contratto.data_fine)}</p></div>
          )}
        </div>
        {contratto.ricorrente && (
          <div className="pt-2 border-t border-gray-100">
            <div className="flex items-center gap-2 mb-2"><Repeat size={14} className="text-bolly-500" aria-hidden="true" /><span className="text-sm font-medium text-bolly-700">Pagamento ricorrente</span></div>
            <div className="grid grid-cols-3 gap-3 text-sm">
              <div><p className="text-gray-500">Importo</p><p className="font-medium">{formatEuro(contratto.importo_ricorrente)}</p></div>
              <div><p className="text-gray-500">Frequenza</p><p className="font-medium capitalize">{contratto.frequenza}</p></div>
              <div><p className="text-gray-500">Prossimo</p><p className="font-medium">{contratto.prossimo_addebito ? formatData(contratto.prossimo_addebito) : '—'}</p></div>
            </div>
          </div>
        )}
        {contratto.note && <div className="text-sm pt-2 border-t border-gray-100"><p className="text-gray-500">Note</p><p className="text-gray-700">{contratto.note}</p></div>}
      </Card>

      {chartData.length >= 2 && (
        <Card className="p-4">
          <h3 className="font-semibold text-gray-900 mb-3">Andamento importi</h3>
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="periodo" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `${v}€`} />
              <Tooltip formatter={v => formatEuro(v)} />
              <Line type="monotone" dataKey="importo" stroke={cat.color} strokeWidth={2.5} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </Card>
      )}

      {chartDataConsumi.length >= 2 && (
        <Card className="p-4">
          <h3 className="font-semibold text-gray-900 mb-3">Andamento consumi ({unitaConsumi})</h3>
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={chartDataConsumi}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="periodo" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `${v}`} />
              <Tooltip formatter={v => [`${Number(v).toLocaleString('it-IT')} ${unitaConsumi}`, 'Consumo']} />
              <Line type="monotone" dataKey="consumo" stroke="#00897B" strokeWidth={2.5} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </Card>
      )}

      {chartDataConsumi.filter(d => d.costoUnitario != null).length >= 2 && (
        <Card className="p-4">
          <h3 className="font-semibold text-gray-900 mb-3">Costo unitario (€/{unitaConsumi})</h3>
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={chartDataConsumi.filter(d => d.costoUnitario != null)}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="periodo" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `${v}€`} />
              <Tooltip formatter={v => [`${Number(v).toFixed(4)} €/${unitaConsumi}`, 'Costo unitario']} />
              <Line type="monotone" dataKey="costoUnitario" stroke="#F59E0B" strokeWidth={2.5} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </Card>
      )}

      </div>

      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-900">Storico bollette</h3>
          <button onClick={onAggiungiBolletta} className="flex items-center gap-1 text-sm font-medium text-bolly-500"><Plus size={16} aria-hidden="true" /> Aggiungi</button>
        </div>
        <div className="space-y-2">
          {bolletteOrdinate.map(b => {
            const stato = getStatoBolletta(b, contratto)
            const bollettaSplit = splits?.find(sp => sp.tipo === 'bolletta' && sp.riferimento_id === String(b.id))
            return (
              <SwipeableCard key={b.id} className="p-4" actions={[
                { icon: <Trash2 size={18} className="text-white" />, label: 'Elimina', className: 'bg-red-500 text-white', onPress: () => onDeleteBolletta(b.id) },
              ]}>
                <div className="flex items-center justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium text-gray-900">{formatEuro(b.importo)}</p>
                      {b.consumo && b.unita_misura && (
                        <span className="text-xs font-medium text-gray-600 bg-gray-100 px-2 py-0.5 rounded-full">{Number(b.consumo).toLocaleString('it-IT')} {b.unita_misura}</span>
                      )}
                      {b.consumo && b.unita_misura && Number(b.consumo) > 0 && (b.costo_energia || b.importo) && (
                        <span className="text-xs font-medium text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full">{((b.costo_energia ? Number(b.costo_energia) : Number(b.importo)) / Number(b.consumo)).toFixed(2)} €/{b.unita_misura}</span>
                      )}
                      {bollettaSplit && (
                        <button onClick={() => onViewSplit(bollettaSplit.id)} aria-label="Vedi dettaglio split">
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-medium bg-social-100 text-social-700">
                            <Split size={10} aria-hidden="true" /> Split
                          </span>
                        </button>
                      )}
                    </div>
                    <p className="text-sm text-gray-500">{b.periodo ? `${formatPeriodo(b.periodo)}${b.periodo_fine && b.periodo_fine !== b.periodo ? ' → ' + formatPeriodo(b.periodo_fine) : ''} · ` : ''}Scade {b.scadenza ? formatData(b.scadenza) : '—'}</p>
                    <div className="mt-1 flex items-center gap-2"><FonteBadge fonte={b.fonte} /><AumentoBadge pct={b.aumento_pct} /></div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge stato={stato} />
                    {!bollettaSplit && (
                      <button onClick={() => onSplit({ tipo: 'bolletta', id: b.id, importo: b.importo, descrizione: `${contratto.fornitore} — ${b.periodo ? formatPeriodo(b.periodo) : 'bolletta'}` })} className="p-1.5 rounded-lg hover:bg-social-50 text-gray-300 hover:text-social-500" title="Dividi" aria-label="Dividi questa bolletta">
                        <Split size={18} aria-hidden="true" />
                      </button>
                    )}
                    {!b.pagata && portaleUrl && (
                      <a href={portaleUrl} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="p-1.5 rounded-lg hover:bg-amber-50 text-amber-600" title={`Paga su ${contratto.fornitore}`} aria-label={`Paga su ${contratto.fornitore}`}>
                        <CreditCard size={18} aria-hidden="true" />
                      </a>
                    )}
                    {b.pdf_url && (
                      <a href={b.pdf_url} target="_blank" rel="noopener noreferrer" onClick={e => apriPdf(e, b.pdf_url)} className="p-1.5 rounded-lg hover:bg-bolly-50 text-bolly-500" title="Apri PDF" aria-label="Apri PDF">
                        <ExternalLink size={18} aria-hidden="true" />
                      </a>
                    )}
                    {!b.pagata && (
                      <button onClick={e => { e.stopPropagation(); onTogglePagata(b.id) }} className="p-1.5 rounded-lg hover:bg-green-50 text-green-600" title="Segna come pagata" aria-label="Segna come pagata">
                        <Check size={18} aria-hidden="true" />
                      </button>
                    )}
                    <EliminaBolletta nome={`${contratto.fornitore}, ${formatEuro(b.importo)}`} onElimina={() => onDeleteBolletta(b.id)} />
                  </div>
                </div>
              </SwipeableCard>
            )
          })}
          {bolletteOrdinate.length === 0 && <p className="text-gray-400 text-sm text-center py-6">Nessuna bolletta registrata</p>}
        </div>
      </div>
    </div>
  )
}

// ============================================================
// FORM CONTRATTO
// ============================================================

const SCORCIATOIE_CONTRATTO = [
  { label: 'Bollo auto', categoria: 'pagopa', fornitore: 'Bollo auto', frequenza: 'annuale' },
  { label: 'RC auto', categoria: 'assicurazione', note: 'RC auto', frequenza: 'annuale' },
  { label: 'TARI', categoria: 'pagopa', fornitore: 'TARI', frequenza: 'annuale' },
  { label: 'IMU', categoria: 'f24', fornitore: 'IMU', frequenza: 'semestrale' },
]

function FormContratto({ onSave, onBack, session, onRefresh, onGoHome, abitazioni, initialForm, categoriaIniziale }) {
  // initialForm presente = arrivo da "Crea nuovo contratto" della schermata Bollette Orfane (Caso 2)
  // Salto direttamente allo Step 2 (Dettagli) con i campi pre-compilati dai dati estratti dal PDF
  const hasInitial = !!initialForm
  const [step, setStep] = useState(hasInitial ? 2 : categoriaIniziale ? 1 : 0)
  const [saving, setSaving] = useState(false)
  const [customMode, setCustomMode] = useState(hasInitial ? !!(CATEGORIE.find(c => c.id === initialForm?.categoria)?.freeText) : false)
  const [customText, setCustomText] = useState(hasInitial && initialForm?.fornitore ? initialForm.fornitore : '')
  const [searchQuery, setSearchQuery] = useState('')
  const [pdfFile, setPdfFile] = useState(null)
  const [uploadStatus, setUploadStatus] = useState('idle')
  const [uploadError, setUploadError] = useState(null)
  const pdfInputRef = useRef(null)
  // AI compila per me — testo libero → Edge Function parse-contratto-da-testo
  const [aiText, setAiText] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState(null)
  const [form, setForm] = useState({
    categoria: categoriaIniziale || '', fornitore: '', intestatario: '', codice: '',
    metodo_ricezione: 'email', domiciliazione: false, data_inizio: '', data_fine: '', note: '',
    ricorrente: false, importo_ricorrente: '', frequenza: 'mensile', prossimo_addebito: '',
    abitazione_id: null,
    ...(initialForm || {}),
  })
  const update = (f, v) => setForm(p => ({ ...p, [f]: v }))

  // 28 nov 2026 — scorciatoie "Scadenze auto e casa": precompilano categoria, nome e frequenza.
  // RC auto non ha nome fisso: si passa dalla lista compagnie (serve a "Paga" e al riconoscimento email).
  const [daScorciatoia, setDaScorciatoia] = useState(false)
  const usaScorciatoia = (s) => {
    setForm(p => ({ ...p, categoria: s.categoria, fornitore: s.fornitore || '', note: s.note || '', ricorrente: true, frequenza: s.frequenza }))
    setCustomMode(!!s.fornitore)
    setCustomText(s.fornitore || '')
    setDaScorciatoia(true)
    setStep(s.fornitore ? 2 : 1)
    if (window.posthog) window.posthog.capture('scorciatoia_contratto', { tipo: s.label })
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const data = { ...form }
      // Converte stringhe vuote in null per campi data opzionali
      if (!data.data_fine) data.data_fine = null
      if (!data.data_inizio) data.data_inizio = null
      if (!data.abitazione_id) data.abitazione_id = null
      if (!data.prossimo_addebito) data.prossimo_addebito = null
      if (data.ricorrente) data.importo_ricorrente = parseFloat(data.importo_ricorrente)
      else { delete data.importo_ricorrente; delete data.frequenza; delete data.prossimo_addebito; delete data.data_fine }
      await onSave(data)
    } catch (e) { console.error(e) }
    setSaving(false)
  }

  const handlePdfAutoFill = async () => {
    if (!pdfFile || !session?.user?.id) return
    setUploadStatus('uploading')
    setUploadError(null)
    try {
      const userId = session.user.id
      const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
      const filePath = `${userId}/${timestamp}.pdf`

      const { error: storageError } = await supabase.storage
        .from('bollette-pdf')
        .upload(filePath, pdfFile, { contentType: 'application/pdf' })
      if (storageError) throw new Error('Errore nel caricamento: ' + storageError.message)

      const pdfUrl = `https://iimzetvymamadclfblgy.supabase.co/storage/v1/object/public/bollette-pdf/${filePath}`

      setUploadStatus('processing')
      const attendiBollettaNuova = await preparaAttesaBollettaNuova(userId)
      // 6 nov 2026: niente più chiamata diretta a Make, passa dalla portineria (Edge Function invia-pdf-make)
      const { error: invioError } = await supabase.functions.invoke('invia-pdf-make', { body: { pdf_url: pdfUrl } })
      if (invioError) throw new Error('Errore nell\'invio al sistema di elaborazione')

      if (!(await attendiBollettaNuova())) {
        setUploadStatus('duplicate')
        if (window.posthog) window.posthog.capture('pdf_upload_doppione', { fonte: 'form_contratto' })
        return
      }
      setUploadStatus('success')
      if (window.posthog) window.posthog.capture('pdf_upload', { fonte: 'form_contratto' })
      setTimeout(async () => { if (onRefresh) await onRefresh(); if (onGoHome) onGoHome(); else onBack() }, 5000)
    } catch (e) {
      console.error('Upload PDF error:', e)
      setUploadStatus('error')
      setUploadError(e.message)
    }
  }

  const handleAiCompile = async () => {
    if (!aiText.trim() || aiLoading) return
    setAiLoading(true)
    setAiError(null)
    try {
      const { data: { session: authSession } } = await supabase.auth.getSession()
      const res = await fetch('https://iimzetvymamadclfblgy.supabase.co/functions/v1/parse-contratto-da-testo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authSession?.access_token}`,
        },
        body: JSON.stringify({
          testo: aiText.trim(),
          abitazioni: (abitazioni || []).map(a => ({ id: a.id, nome: a.nome })),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Errore analisi AI')

      // Misura adozione + qualità via PostHog
      const campi = ['categoria','fornitore','importo_euro','metodo_pagamento','frequenza','abitazione_id','intestatario']
      const estratti = campi.filter(k => data[k] !== null && data[k] !== undefined && data[k] !== '')
      const mancanti = campi.filter(k => !estratti.includes(k))
      if (window.posthog) window.posthog.capture('contratto_da_testo_usato', {
        campi_estratti: estratti, campi_mancanti: mancanti, n_estratti: estratti.length,
      })

      // Prefill form con i campi estratti
      setForm(prev => {
        const next = { ...prev }
        if (data.categoria) next.categoria = data.categoria
        if (data.fornitore) next.fornitore = data.fornitore
        if (data.intestatario) next.intestatario = data.intestatario
        if (data.metodo_pagamento === 'rid') next.domiciliazione = true
        if (data.frequenza) next.frequenza = data.frequenza
        if (data.abitazione_id) next.abitazione_id = data.abitazione_id
        if (data.importo_euro && Number(data.importo_euro) > 0) {
          next.ricorrente = true
          next.importo_ricorrente = String(data.importo_euro)
        }
        return next
      })

      // Navigazione intelligente: se Claude ha estratto la categoria, salta lo Step 0
      if (data.categoria) {
        const catInfo = CATEGORIE.find(c => c.id === data.categoria)
        const isFreeText = catInfo?.freeText || false
        setCustomMode(isFreeText)
        // Se la categoria è freeText (pagopa, f24, finanziamento, affitto, altro) e abbiamo un fornitore,
        // pre-popoliamo customText così l'input testuale dello Step 1 mostra già il valore
        if (isFreeText && data.fornitore) setCustomText(data.fornitore)
        // Se c'è anche il fornitore vai direttamente ai dettagli, altrimenti allo Step 1 per sceglierlo
        setStep(data.fornitore ? 2 : 1)
      }
      // Se categoria assente l'utente resta allo Step 0 e la sceglie a mano,
      // gli altri prefilled (importo, frequenza, ecc.) restano nello stato form

      setAiText('')
    } catch (e) {
      console.error('AI compile error:', e)
      setAiError(e.message || 'Errore generico')
    } finally {
      setAiLoading(false)
    }
  }

  // Step "bolletta" — upload PDF per auto-fill
  if (step === 'bolletta') {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <button onClick={() => { setStep(2); setPdfFile(null); setUploadStatus('idle'); setUploadError(null) }} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
          <h1 className="text-xl font-bold text-gray-900">Carica bolletta</h1>
        </div>
        <p className="text-sm text-gray-500">Carica una bolletta di <span className="font-semibold text-gray-900">{form.fornitore}</span> e compileremo automaticamente i dati del contratto.</p>

        {uploadStatus === 'success' ? (
          <Card className="p-6 text-center">
            <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center mx-auto">
              <Check size={24} className="text-green-600" />
            </div>
            <p className="text-sm font-medium text-gray-900 mt-3">Bolletta caricata!</p>
            <p className="text-xs text-gray-500 mt-1">Contratto e bolletta verranno creati automaticamente in pochi secondi.</p>
          </Card>
        ) : uploadStatus === 'duplicate' ? (
          <Card className="p-6 text-center" role="status">
            <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto">
              <AlertTriangle size={24} className="text-amber-600" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-gray-900 mt-3">Questa bolletta c'era già</p>
            <p className="text-xs text-gray-500 mt-1">Hai già una bolletta con lo stesso importo e la stessa scadenza, quindi non l'abbiamo aggiunta di nuovo.</p>
            <button onClick={() => { if (onGoHome) onGoHome(); else onBack() }} className="mt-4 w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl">Ho capito</button>
          </Card>
        ) : (
          <>
            <Card
              className={`p-6 border-dashed border-2 text-center cursor-pointer transition-colors ${pdfFile ? 'border-bolly-500 bg-bolly-50' : 'border-gray-300 hover:border-gray-400'}`}
              onClick={() => pdfInputRef.current?.click()}
            >
              <input ref={pdfInputRef} type="file" accept="application/pdf" className="hidden"
                onChange={e => { if (e.target.files?.[0]) setPdfFile(e.target.files[0]) }} />
              {pdfFile ? (
                <>
                  <Check size={32} className="text-bolly-500 mx-auto" />
                  <p className="text-sm font-medium text-gray-900 mt-3">{pdfFile.name}</p>
                  <p className="text-xs text-gray-400 mt-1">Tocca per cambiare file</p>
                </>
              ) : (
                <>
                  <Upload size={32} className="text-gray-400 mx-auto" />
                  <p className="text-sm font-medium text-gray-700 mt-3">Tocca per selezionare il PDF della bolletta</p>
                  <p className="text-xs text-gray-400 mt-1">L'AI rileverà importo, scadenza, codice cliente e creerà il contratto per te</p>
                </>
              )}
            </Card>
            {uploadError && <p className="text-sm text-red-600 text-center">{uploadError}</p>}
            <button onClick={handlePdfAutoFill} disabled={!pdfFile || uploadStatus !== 'idle'}
              className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40">
              {uploadStatus === 'uploading' ? 'Caricamento...' : uploadStatus === 'processing' ? 'Elaborazione AI...' : 'Analizza bolletta'}
            </button>
          </>
        )}
      </div>
    )
  }

  // Step 0: Categoria
  if (step === 0) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
          <h1 className="text-xl font-bold text-gray-900">Nuovo contratto</h1>
        </div>

        {/* Banner "Compila per me" — testo libero → AI → prefill form */}
        <Card className="p-4 bg-bolly-50 border border-bolly-200">
          <div className="flex items-start gap-3 mb-3">
            <div className="w-10 h-10 rounded-full bg-bolly-100 flex items-center justify-center flex-shrink-0">
              <Sparkles size={20} className="text-bolly-600" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-semibold text-bolly-700">Descrivilo a parole</p>
              <p className="text-xs text-bolly-600 mt-0.5">Ci penso io a compilare i campi</p>
            </div>
          </div>
          <textarea
            value={aiText}
            onChange={e => setAiText(e.target.value)}
            placeholder="es. Ho la luce con Octopus, pago 80€ al mese con RID"
            rows={3}
            disabled={aiLoading}
            className="w-full px-3 py-2 rounded-xl border border-bolly-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-sm bg-white resize-none disabled:opacity-60"
          />
          {aiError && <p className="text-xs text-red-600 mt-2">{aiError}</p>}
          <button
            onClick={handleAiCompile}
            disabled={!aiText.trim() || aiLoading}
            className="w-full mt-3 py-2.5 bg-bolly-500 text-white font-semibold rounded-xl text-sm disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {aiLoading ? (<><Loader2 size={16} className="animate-spin" /> Sto leggendo...</>) : 'Compila per me'}
          </button>
        </Card>

        <div>
          <p className="text-gray-500 mb-2">Scadenze auto e casa</p>
          <div className="flex flex-wrap gap-2">
            {SCORCIATOIE_CONTRATTO.map(s => (
              <button key={s.label} type="button" onClick={() => usaScorciatoia(s)}
                className="py-2 px-4 rounded-full text-sm font-medium border border-bolly-200 bg-white text-bolly-700 hover:bg-bolly-50">
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <p className="text-gray-500">Oppure seleziona la categoria</p>
        <div className="grid grid-cols-2 gap-3">
          {CATEGORIE.map(cat => {
            const Icon = IconMap[cat.icon] || Package
            return (
              <Card key={cat.id} className="p-4 text-center" onClick={() => {
                // se prima aveva toccato una scorciatoia e poi è tornato indietro, ripulisco quello che aveva precompilato
                if (daScorciatoia) { setForm(p => ({ ...p, note: '', ricorrente: false, frequenza: 'mensile' })); setDaScorciatoia(false) }
                update('categoria', cat.id); setCustomMode(cat.freeText || false); setCustomText(''); setStep(1)
              }}>
                <div className="flex flex-col items-center gap-2">
                  <div className="w-12 h-12 rounded-xl flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <Icon size={24} style={{ color: cat.color }} />
                  </div>
                  <p className="font-medium text-gray-900">{cat.label}</p>
                </div>
              </Card>
            )
          })}
        </div>
      </div>
    )
  }

  // Step 1: Fornitore
  if (step === 1) {
    const catInfo = CATEGORIE.find(c => c.id === form.categoria)
    const fornitori = FORNITORI[form.categoria] || []

    if (catInfo?.freeText || customMode) {
      return (
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <button onClick={() => catInfo?.freeText ? setStep(0) : setCustomMode(false)} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
            <h1 className="text-xl font-bold text-gray-900">Cosa devi pagare?</h1>
          </div>
          <div className="space-y-3">
            <p className="text-sm text-gray-500">Descrivi il pagamento</p>
            <input type="text" value={customText} onChange={e => setCustomText(e.target.value)} placeholder={catInfo?.placeholder || 'Nome fornitore o descrizione...'} autoFocus
              className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-base" />
            <button onClick={() => { update('fornitore', customText); setStep(2) }} disabled={!customText.trim()}
              className="w-full py-3 bg-bolly-500 text-white rounded-xl font-semibold disabled:opacity-40">Continua</button>
          </div>
        </div>
      )
    }

    const risultatiRicerca = searchQuery.length >= 2 ? cercaFornitore(form.categoria, searchQuery) : []
    const mostraRicerca = searchQuery.length >= 2

    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <button onClick={() => { setStep(0); setSearchQuery('') }} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
          <h1 className="text-xl font-bold text-gray-900">Seleziona fornitore</h1>
        </div>
        <div className="relative">
          <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
            placeholder="Cerca fornitore..." className="w-full pl-10 pr-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-base" />
        </div>
        <div className="space-y-2">
          {mostraRicerca ? (
            risultatiRicerca.length > 0 ? risultatiRicerca.map(f => (
              <Card key={f} className="p-4" onClick={() => { update('fornitore', f); setSearchQuery(''); setStep(2) }}>
                <p className="font-medium text-gray-900">{f}</p>
              </Card>
            )) : (
              <div className="text-center py-4">
                <p className="text-gray-500 text-sm mb-3">Nessun fornitore trovato per "{searchQuery}"</p>
                <button onClick={() => { setCustomText(searchQuery); setSearchQuery(''); setCustomMode(true) }}
                  className="text-bolly-600 font-medium text-sm">Aggiungi "{searchQuery}" manualmente →</button>
              </div>
            )
          ) : (
            <>
              {fornitori.map(f => (
                <Card key={f} className="p-4" onClick={() => { update('fornitore', f); setStep(2) }}>
                  <p className="font-medium text-gray-900">{f}</p>
                </Card>
              ))}
            </>
          )}
          {!mostraRicerca && (
            <Card className="p-4 border-dashed border-2 border-gray-200" onClick={() => setCustomMode(true)}>
              <div className="flex items-center gap-2 text-gray-500"><PenLine size={18} /><p className="font-medium">Scrivi nome personalizzato...</p></div>
            </Card>
          )}
        </div>
      </div>
    )
  }

  // Step 2: Dettagli
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button onClick={() => setStep(1)} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
        <h1 className="text-xl font-bold text-gray-900">Dettagli contratto</h1>
      </div>

      {/* Banner "Hai già una bolletta?" */}
      <Card className="p-4 bg-bolly-50 border border-bolly-200 cursor-pointer" onClick={() => setStep('bolletta')}>
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-bolly-100 flex items-center justify-center flex-shrink-0">
            <Upload size={20} className="text-bolly-600" />
          </div>
          <div className="flex-1">
            <p className="text-sm font-semibold text-bolly-700">Hai già una bolletta di {form.fornitore}?</p>
            <p className="text-xs text-bolly-600 mt-0.5">Caricala e compileremo i dati automaticamente</p>
          </div>
          <ChevronRight size={18} className="text-bolly-400" />
        </div>
      </Card>

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Intestatario</label>
          <input type="text" value={form.intestatario} onChange={e => update('intestatario', e.target.value)} placeholder="Nome e cognome"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Codice cliente / N° contratto</label>
          <input type="text" value={form.codice} onChange={e => update('codice', e.target.value)} placeholder="Opzionale"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Ricezione bollette</label>
          <div className="flex gap-2">
            {['email', 'portale', 'cartaceo'].map(m => (
              <button key={m} onClick={() => update('metodo_ricezione', m)}
                className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${form.metodo_ricezione === m ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}>
                {m.charAt(0).toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium text-gray-700">Domiciliazione bancaria</label>
          <button onClick={() => update('domiciliazione', !form.domiciliazione)} className={`w-12 h-7 rounded-full transition-colors ${form.domiciliazione ? 'bg-bolly-500' : 'bg-gray-300'}`}>
            <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${form.domiciliazione ? 'translate-x-6' : 'translate-x-1'}`} />
          </button>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Data inizio contratto</label>
          <input type="date" value={form.data_inizio} onChange={e => update('data_inizio', e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
            style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
        </div>

        {/* Ricorrente */}
        <div className="pt-2 border-t border-gray-100">
          <div className="flex items-center justify-between">
            <div><label className="text-sm font-medium text-gray-700">Importo fisso ricorrente</label><p className="text-xs text-gray-400 mt-0.5">Per abbonamenti e spese a importo fisso</p></div>
            <button onClick={() => update('ricorrente', !form.ricorrente)} className={`w-12 h-7 rounded-full transition-colors ${form.ricorrente ? 'bg-pink-500' : 'bg-gray-300'}`}>
              <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${form.ricorrente ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
          {form.ricorrente && (
            <div className="mt-3 space-y-3 p-3 bg-pink-50 rounded-xl">
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Importo (€)</label>
                <input type="number" step="0.01" value={form.importo_ricorrente} onChange={e => update('importo_ricorrente', e.target.value)} placeholder="es. 13.99"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none" />
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Frequenza</label>
                <div className="flex flex-col gap-2">
                  <div className="flex justify-center gap-2">
                    {[{ id: 'mensile', l: 'Mensile' }, { id: 'bimestrale', l: 'Bimestrale' }, { id: 'trimestrale', l: 'Trimestrale' }].map(f => (
                      <button key={f.id} onClick={() => update('frequenza', f.id)}
                        className={`py-2 px-3 rounded-xl text-xs font-medium border ${form.frequenza === f.id ? 'bg-pink-100 border-pink-300 text-pink-700' : 'border-gray-200 text-gray-600'}`}>{f.l}</button>
                    ))}
                  </div>
                  <div className="flex justify-center gap-2">
                    {[{ id: 'semestrale', l: 'Semestrale' }, { id: 'annuale', l: 'Annuale' }].map(f => (
                      <button key={f.id} onClick={() => update('frequenza', f.id)}
                        className={`py-2 px-3 rounded-xl text-xs font-medium border ${form.frequenza === f.id ? 'bg-pink-100 border-pink-300 text-pink-700' : 'border-gray-200 text-gray-600'}`}>{f.l}</button>
                    ))}
                  </div>
                </div>
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Prossimo addebito</label>
                <input type="date" value={form.prossimo_addebito} onChange={e => update('prossimo_addebito', e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none bg-white text-gray-900"
                  style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Data fine (opzionale)</label>
                <div className="relative">
                  <input type="date" value={form.data_fine} onChange={e => update('data_fine', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none bg-white text-gray-900"
                    style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                  {form.data_fine && (
                    <button type="button" onClick={() => update('data_fine', '')} className="absolute right-10 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-gray-100 text-gray-400">
                      <X size={16} />
                    </button>
                  )}
                </div>
                <p className="text-xs text-gray-400 mt-1">{form.categoria === 'finanziamento' ? 'Quando termina il piano di rimborso' : 'Quando scade il contratto'}</p>
              </div>
            </div>
          )}
        </div>

        {/* Abitazione */}
        {abitazioni && abitazioni.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Abitazione</label>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => update('abitazione_id', null)}
                className={`py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${!form.abitazione_id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}
              >
                Nessuna
              </button>
              {abitazioni.map(ab => {
                const iconInfo = getIconaAbitazione(ab.icona)
                const AbIcon = iconInfo.icon
                return (
                  <button
                    key={ab.id}
                    onClick={() => update('abitazione_id', ab.id)}
                    className={`py-2 px-3 rounded-xl text-sm font-medium border transition-colors flex items-center gap-1.5 ${form.abitazione_id === ab.id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}
                  >
                    <AbIcon size={14} />
                    {ab.nome}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Note</label>
          <textarea value={form.note} onChange={e => update('note', e.target.value)} rows={2} placeholder="Opzionale"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none resize-none" />
        </div>
      </div>
      <button onClick={handleSave} disabled={saving || !form.fornitore}
        className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40">{saving ? 'Salvataggio...' : 'Salva contratto'}</button>
    </div>
  )
}

// ============================================================
// FORM BOLLETTA
// ============================================================

function FormBolletta({ contratti, contrattoId, onSave, onBack, session, onRefresh, onGoHome }) {
  const [mode, setMode] = useState('contratto')
  const [saving, setSaving] = useState(false)
  const [pdfFile, setPdfFile] = useState(null)
  const [uploadStatus, setUploadStatus] = useState('idle') // idle, uploading, processing, success, error
  const [uploadError, setUploadError] = useState(null)
  const fileInputRef = useRef(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [scanSuccess, setScanSuccess] = useState(false)
  const scanFileInputRef = useRef(null)
  const [form, setForm] = useState({
    contratto_id: contrattoId || (contratti[0]?.id || ''),
    importo: '', periodo: '', periodo_fine: '', emissione: '', scadenza: '', descrizione_libera: '', metodo_pagamento: null,
    consumo: '', unita_misura: '', costo_energia: '',
  })
  const update = (f, v) => setForm(p => ({ ...p, [f]: v }))

  const handlePdfUpload = async () => {
    if (!pdfFile || !session?.user?.id) return
    setUploadStatus('uploading')
    setUploadError(null)
    try {
      const userId = session.user.id
      const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
      const filePath = `${userId}/${timestamp}.pdf`

      const { error: storageError } = await supabase.storage
        .from('bollette-pdf')
        .upload(filePath, pdfFile, { contentType: 'application/pdf' })
      if (storageError) throw new Error('Errore nel caricamento del file: ' + storageError.message)

      const pdfUrl = `https://iimzetvymamadclfblgy.supabase.co/storage/v1/object/public/bollette-pdf/${filePath}`

      setUploadStatus('processing')
      // Se arriviamo dal dettaglio di un contratto, passiamo l'id allo scenario Make
      // così la bolletta viene linkata a quel contratto invece di cercare per fornitore
      const webhookBody = { user_id: userId, pdf_url: pdfUrl }
      if (contrattoId) webhookBody.contratto_id = Number(contrattoId)
      const attendiBollettaNuova = await preparaAttesaBollettaNuova(userId)
      // 6 nov 2026: passa dalla portineria (Edge Function invia-pdf-make); user_id lo prende dal login
      const { error: invioError } = await supabase.functions.invoke('invia-pdf-make', { body: webhookBody })
      if (invioError) throw new Error('Errore nell\'invio al sistema di elaborazione')

      if (!(await attendiBollettaNuova())) {
        setUploadStatus('duplicate')
        if (window.posthog) window.posthog.capture('pdf_upload_doppione', { fonte: 'form_bolletta' })
        return
      }
      setUploadStatus('success')
      if (window.posthog) window.posthog.capture('pdf_upload', { fonte: 'form_bolletta' })
      setTimeout(async () => { if (onRefresh) await onRefresh(); if (onGoHome) onGoHome(); else onBack() }, 5000)
    } catch (e) {
      console.error('Upload PDF error:', e)
      setUploadStatus('error')
      setUploadError(e.message)
    }
  }

  const handleScanBolletta = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setScanning(true)
    setScanError('')
    try {
      const result = await leggiFotoBolletta(file)

      // Se arriviamo dal dettaglio di un contratto, lo usiamo direttamente
      // e saltiamo la ricerca/creazione per fornitore
      let contrattoIdToUse = contrattoId ? Number(contrattoId) : null
      if (!contrattoIdToUse && result.fornitore) {
        const { data: matchContratti } = await supabase
          .from('contratti')
          .select('id')
          .eq('user_id', session.user.id)
          .ilike('fornitore', `%${result.fornitore}%`)
        if (matchContratti?.length > 0) {
          contrattoIdToUse = matchContratti[0].id
        } else {
          // Crea nuovo contratto
          const nuovoContratto = await createContratto({
            fornitore: result.fornitore,
            categoria: result.categoria || 'altro',
            metodo_pagamento: result.metodo_pagamento || 'manuale',
          })
          contrattoIdToUse = nuovoContratto.id
        }
      }

      // Crea bolletta
      await createBolletta(bollettaDaScansione(result, contrattoIdToUse))

      setScanSuccess(true)
      if (window.posthog) window.posthog.capture('bolletta_scan', { fornitore: result.fornitore })
      setTimeout(async () => { if (onRefresh) await onRefresh(); if (onGoHome) onGoHome(); else onBack() }, 3000)
    } catch (err) {
      console.error('Errore OCR bolletta:', err)
      setScanError(err.message || 'Non sono riuscito a leggere la bolletta. Riprova con una foto più nitida.')
    }
    setScanning(false)
    if (scanFileInputRef.current) scanFileInputRef.current.value = ''
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const data = {
        importo: parseFloat(form.importo),
        periodo: form.periodo ? form.periodo + '-01' : null,
        periodo_fine: form.periodo_fine ? form.periodo_fine + '-01' : null,
        emissione: form.emissione || null,
        scadenza: form.scadenza,
        metodo_pagamento: form.metodo_pagamento,
        stato_elaborazione: 'ok',
        consumo: form.consumo ? parseFloat(form.consumo) : null,
        unita_misura: form.consumo && form.unita_misura ? form.unita_misura : null,
        costo_energia: form.costo_energia ? parseFloat(form.costo_energia) : null,
      }
      // RID con scadenza passata → già addebitata automaticamente
      if (form.metodo_pagamento === 'rid' && form.scadenza && new Date(form.scadenza) < new Date()) {
        data.pagata = true
      }
      if (mode === 'libero') {
        data.descrizione_libera = form.descrizione_libera
        data.fonte = 'manuale'
        // Se siamo arrivati dal dettaglio di un contratto, manteniamo il link
        data.contratto_id = contrattoId ? Number(contrattoId) : null
      } else {
        data.contratto_id = Number(form.contratto_id)
        data.fonte = 'manuale'
      }
      await onSave(data)
    } catch (e) { console.error(e) }
    setSaving(false)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
        <h1 className="text-xl font-bold text-gray-900">Nuova bolletta</h1>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {[
          { id: 'contratto', l: 'Da contratto', Icon: FileText },
          { id: 'libero', l: 'Manuale', Icon: PenLine },
          { id: 'pdf', l: 'Carica PDF', Icon: Upload },
          { id: 'scan', l: 'Scansiona', Icon: ScanLine },
        ].map(m => (
          <button key={m.id} onClick={() => setMode(m.id)}
            className={`py-3 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 ${
              mode === m.id
                ? 'bg-bolly-50 border-2 border-bolly-400 text-bolly-700 shadow-sm'
                : 'bg-gray-50 border-2 border-gray-200 text-gray-600 hover:border-gray-300'
            }`}>
            <m.Icon size={16} />
            {m.l}
          </button>
        ))}
      </div>

      {mode === 'pdf' && (
        <div className="space-y-4">
          {uploadStatus === 'success' ? (
            <Card className="p-6 text-center">
              <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center mx-auto">
                <Check size={24} className="text-green-600" />
              </div>
              <p className="text-sm font-medium text-gray-900 mt-3">PDF caricato con successo!</p>
              <p className="text-xs text-gray-500 mt-1">La bolletta verrà elaborata in pochi secondi.</p>
            </Card>
          ) : uploadStatus === 'duplicate' ? (
            <Card className="p-6 text-center" role="status">
              <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto">
                <AlertTriangle size={24} className="text-amber-600" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-gray-900 mt-3">Questa bolletta c'era già</p>
              <p className="text-xs text-gray-500 mt-1">Hai già una bolletta con lo stesso importo e la stessa scadenza, quindi non l'abbiamo aggiunta di nuovo.</p>
              <button onClick={() => { if (onGoHome) onGoHome(); else onBack() }} className="mt-4 w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl">Ho capito</button>
            </Card>
          ) : (
            <>
              <Card
                className={`p-6 border-dashed border-2 text-center cursor-pointer transition-colors ${pdfFile ? 'border-bolly-500 bg-bolly-50' : 'border-gray-300 hover:border-gray-400'}`}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  onChange={e => { if (e.target.files?.[0]) setPdfFile(e.target.files[0]) }}
                />
                {pdfFile ? (
                  <>
                    <Check size={32} className="text-bolly-500 mx-auto" />
                    <p className="text-sm font-medium text-gray-900 mt-3">{pdfFile.name}</p>
                    <p className="text-xs text-gray-400 mt-1">Tocca per cambiare file</p>
                  </>
                ) : (
                  <>
                    <Upload size={32} className="text-gray-400 mx-auto" />
                    <p className="text-sm font-medium text-gray-700 mt-3">Tocca per selezionare il PDF</p>
                    <p className="text-xs text-gray-400 mt-1">L'AI riconosce automaticamente fornitore, importo e scadenza</p>
                  </>
                )}
              </Card>

              {uploadStatus === 'error' && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
                  {uploadError || 'Si è verificato un errore. Riprova.'}
                </div>
              )}

              {pdfFile && uploadStatus !== 'uploading' && uploadStatus !== 'processing' && (
                <button
                  onClick={handlePdfUpload}
                  className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl hover:bg-bolly-600 transition-colors"
                >Analizza bolletta</button>
              )}

              {(uploadStatus === 'uploading' || uploadStatus === 'processing') && (
                <div className="flex items-center justify-center gap-3 py-3">
                  <Loader2 size={20} className="animate-spin text-bolly-500" />
                  <p className="text-sm text-gray-600">
                    {uploadStatus === 'uploading' ? 'Caricamento PDF...' : 'Analisi in corso...'}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {mode === 'scan' && (
        <div className="space-y-4">
          <input
            ref={scanFileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleScanBolletta}
            className="hidden"
          />
          {scanSuccess ? (
            <Card className="p-6 text-center">
              <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center mx-auto">
                <Check size={24} className="text-green-600" />
              </div>
              <p className="text-sm font-medium text-gray-900 mt-3">Bolletta registrata!</p>
              <p className="text-xs text-gray-500 mt-1">I dati sono stati estratti e salvati automaticamente.</p>
            </Card>
          ) : scanning ? (
            <Card className="p-6 text-center">
              <Loader2 size={32} className="animate-spin text-bolly-500 mx-auto" />
              <p className="text-sm font-medium text-gray-900 mt-3">Analizzo la bolletta...</p>
              <p className="text-xs text-gray-400 mt-1">Sto leggendo fornitore, importo, scadenza e altri dati</p>
            </Card>
          ) : (
            <>
              <Card
                className="p-6 border-dashed border-2 border-gray-300 hover:border-gray-400 text-center cursor-pointer transition-colors"
                onClick={() => scanFileInputRef.current?.click()}
              >
                <ScanLine size={32} className="text-gray-400 mx-auto" />
                <p className="text-sm font-medium text-gray-700 mt-3">Tocca per scattare una foto alla bolletta</p>
                <p className="text-xs text-gray-400 mt-1">L'AI riconosce automaticamente fornitore, importo, scadenza e la salva per te</p>
              </Card>

              {scanError && (
                <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
                  <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                  {scanError}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {mode === 'contratto' && !contrattoId && !form.contratto_id && (
        contratti.length === 0 ? (
          <Card className="p-6 text-center">
            <Package size={32} className="text-gray-300 mx-auto mb-3" />
            <p className="font-medium text-gray-700">Nessun contratto ancora</p>
            <p className="text-sm text-gray-400 mt-1">Crea prima un contratto dalla sezione "Nuovo contratto", poi potrai aggiungere bollette qui.</p>
          </Card>
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-gray-500">Seleziona il contratto</p>
            {contratti.map(c => (
              <Card key={c.id} className="p-4" onClick={() => update('contratto_id', c.id)}>
                <div className="flex items-center gap-3">
                  <CategoriaIcon categoriaId={c.categoria} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-900">{c.fornitore}</p>
                    <p className="text-sm text-gray-500">{getCategoria(c.categoria).label}</p>
                  </div>
                  <ChevronRight size={18} className="text-gray-400" />
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {mode === 'contratto' && (contrattoId || form.contratto_id) && (() => {
        const selContratto = contratti.find(c => c.id === (contrattoId || Number(form.contratto_id)))
        return (
          <>
            {!contrattoId && (
              <Card className="p-4 border-bolly-200 bg-bolly-50" onClick={() => update('contratto_id', '')}>
                <div className="flex items-center gap-3">
                  <CategoriaIcon categoriaId={selContratto?.categoria} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-900">{selContratto?.fornitore}</p>
                    <p className="text-sm text-bolly-500">Tocca per cambiare</p>
                  </div>
                </div>
              </Card>
            )}
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Importo (€)</label>
                <input type="number" step="0.01" value={form.importo} onChange={e => update('importo', e.target.value)} placeholder="0.00"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Periodo di competenza</label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-xs text-gray-400">Da</span>
                    <input type="month" value={form.periodo} onChange={e => update('periodo', e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                      style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                  </div>
                  <div>
                    <span className="text-xs text-gray-400">A</span>
                    <input type="month" value={form.periodo_fine} onChange={e => update('periodo_fine', e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                      style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-sm font-medium text-gray-700 mb-1">Emissione</label>
                  <input type="date" value={form.emissione} onChange={e => update('emissione', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                    style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                </div>
                <div><label className="block text-sm font-medium text-gray-700 mb-1">Scadenza</label>
                  <input type="date" value={form.scadenza} onChange={e => update('scadenza', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                    style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Metodo di pagamento</label>
                <div className="flex gap-2">
                  {[{ id: 'rid', l: 'RID' }, { id: 'bollettino', l: 'Bollettino' }, { id: 'manuale', l: 'Manuale' }].map(m => (
                    <button key={m.id} onClick={() => update('metodo_pagamento', m.id)}
                      className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${form.metodo_pagamento === m.id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}>
                      {m.l}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Consumo (opzionale)</label>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" step="0.01" value={form.consumo} onChange={e => update('consumo', e.target.value)} placeholder="es. 245"
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
                  <div className="flex gap-1">
                    {['kWh', 'Smc', 'mc'].map(u => (
                      <button key={u} onClick={() => update('unita_misura', u)}
                        className={`flex-1 py-2 rounded-xl text-xs font-medium border transition-colors ${form.unita_misura === u ? 'bg-blue-50 border-blue-300 text-blue-600' : 'border-gray-200 text-gray-500'}`}>
                        {u}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {form.consumo && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Costo energia (opzionale)</label>
                <input type="number" step="0.01" value={form.costo_energia} onChange={e => update('costo_energia', e.target.value)} placeholder="Solo componente energia, senza oneri/IVA"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
                <p className="text-xs text-gray-400 mt-1">Usato per calcolare il costo unitario €/{form.unita_misura || 'kWh'}</p>
              </div>
              )}
            </div>
            <button onClick={handleSave}
              disabled={saving || !form.importo || !form.scadenza || !form.metodo_pagamento}
              className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40">{saving ? 'Salvataggio...' : 'Salva bolletta'}</button>
          </>
        )
      })()}

      {mode === 'libero' && (
        <>
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Descrizione pagamento</label>
              <input type="text" value={form.descrizione_libera} onChange={e => update('descrizione_libera', e.target.value)}
                placeholder="Scrivi cosa devi pagare, es. Rata frigorifero, Bollo auto..." autoFocus
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Importo (€)</label>
              <input type="number" step="0.01" value={form.importo} onChange={e => update('importo', e.target.value)} placeholder="0.00"
                className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Periodo di competenza</label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-xs text-gray-400">Da</span>
                  <input type="month" value={form.periodo} onChange={e => update('periodo', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                    style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                </div>
                <div>
                  <span className="text-xs text-gray-400">A</span>
                  <input type="month" value={form.periodo_fine} onChange={e => update('periodo_fine', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                    style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Emissione</label>
                <input type="date" value={form.emissione} onChange={e => update('emissione', e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                  style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Scadenza</label>
                <input type="date" value={form.scadenza} onChange={e => update('scadenza', e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
                  style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Metodo di pagamento</label>
              <div className="flex gap-2">
                {[{ id: 'rid', l: 'RID' }, { id: 'bollettino', l: 'Bollettino' }, { id: 'manuale', l: 'Manuale' }].map(m => (
                  <button key={m.id} onClick={() => update('metodo_pagamento', m.id)}
                    className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${form.metodo_pagamento === m.id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}>
                    {m.l}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <button onClick={handleSave}
            disabled={saving || !form.importo || !form.scadenza || !form.descrizione_libera.trim() || !form.metodo_pagamento}
            className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40">{saving ? 'Salvataggio...' : 'Salva bolletta'}</button>
        </>
      )}
    </div>
  )
}

// ============================================================
// FORM MODIFICA CONTRATTO
// ============================================================

function FormModificaContratto({ contratto, onSave, onBack, abitazioni, bollette = [] }) {
  const [saving, setSaving] = useState(false)
  const [pendingCategoria, setPendingCategoria] = useState(null)
  const [form, setForm] = useState({
    categoria: contratto.categoria || '',
    fornitore: contratto.fornitore || '',
    intestatario: contratto.intestatario || '',
    codice: contratto.codice || '',
    metodo_ricezione: contratto.metodo_ricezione || 'email',
    domiciliazione: contratto.domiciliazione || false,
    data_inizio: contratto.data_inizio || '',
    data_fine: contratto.data_fine || '',
    note: contratto.note || '',
    ricorrente: contratto.ricorrente || false,
    importo_ricorrente: contratto.importo_ricorrente || '',
    frequenza: contratto.frequenza || 'mensile',
    prossimo_addebito: contratto.prossimo_addebito || '',
    abitazione_id: contratto.abitazione_id || null,
  })
  const update = (f, v) => setForm(p => ({ ...p, [f]: v }))

  const bolletteCount = useMemo(
    () => bollette.filter(b => b.contratto_id === contratto.id).length,
    [bollette, contratto.id]
  )

  const handleSelezionaCategoria = (nuovaCategoria) => {
    if (nuovaCategoria === form.categoria) return
    if (bolletteCount > 0 && nuovaCategoria !== contratto.categoria) {
      setPendingCategoria(nuovaCategoria)
    } else {
      update('categoria', nuovaCategoria)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const data = { ...form }
      // Converte stringhe vuote in null per campi data opzionali
      if (!data.data_fine) data.data_fine = null
      if (!data.data_inizio) data.data_inizio = null
      if (!data.abitazione_id) data.abitazione_id = null
      if (!data.prossimo_addebito) data.prossimo_addebito = null
      if (data.ricorrente) data.importo_ricorrente = parseFloat(data.importo_ricorrente)
      else { delete data.importo_ricorrente; delete data.frequenza; delete data.prossimo_addebito; delete data.data_fine }
      await onSave(data)
    } catch (e) { console.error(e) }
    setSaving(false)
  }

  return (
    <div className="space-y-6 pb-16">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-600" /></button>
        <h1 className="text-xl font-bold text-gray-900">Modifica contratto</h1>
      </div>
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Categoria</label>
          <div className="grid grid-cols-4 gap-2">
            {CATEGORIE.map(cat => {
              const Icon = IconMap[cat.icon] || Package
              const attiva = form.categoria === cat.id
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => handleSelezionaCategoria(cat.id)}
                  className={`flex flex-col items-center gap-1 py-2 px-1 rounded-xl border transition-colors ${attiva ? 'bg-bolly-50 border-bolly-300' : 'border-gray-200 hover:bg-gray-50'}`}
                >
                  <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <Icon size={16} style={{ color: cat.color }} />
                  </div>
                  <span className={`text-[11px] font-medium leading-tight text-center ${attiva ? 'text-bolly-600' : 'text-gray-600'}`}>{cat.label}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Fornitore</label>
          <input type="text" value={form.fornitore} onChange={e => update('fornitore', e.target.value)} placeholder="Nome fornitore"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Intestatario</label>
          <input type="text" value={form.intestatario} onChange={e => update('intestatario', e.target.value)} placeholder="Nome e cognome"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Codice cliente / N° contratto</label>
          <input type="text" value={form.codice} onChange={e => update('codice', e.target.value)} placeholder="Opzionale"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Ricezione bollette</label>
          <div className="flex gap-2">
            {['email', 'portale', 'cartaceo'].map(m => (
              <button key={m} onClick={() => update('metodo_ricezione', m)}
                className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${form.metodo_ricezione === m ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}>
                {m.charAt(0).toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium text-gray-700">Domiciliazione bancaria</label>
          <button onClick={() => update('domiciliazione', !form.domiciliazione)} className={`w-12 h-7 rounded-full transition-colors ${form.domiciliazione ? 'bg-bolly-500' : 'bg-gray-300'}`}>
            <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${form.domiciliazione ? 'translate-x-6' : 'translate-x-1'}`} />
          </button>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Data inizio contratto</label>
          <input type="date" value={form.data_inizio} onChange={e => update('data_inizio', e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none bg-white text-gray-900"
            style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
        </div>
        <div className="pt-2 border-t border-gray-100">
          <div className="flex items-center justify-between">
            <div><label className="text-sm font-medium text-gray-700">Importo fisso ricorrente</label><p className="text-xs text-gray-400 mt-0.5">Per abbonamenti e spese a importo fisso</p></div>
            <button onClick={() => update('ricorrente', !form.ricorrente)} className={`w-12 h-7 rounded-full transition-colors ${form.ricorrente ? 'bg-pink-500' : 'bg-gray-300'}`}>
              <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${form.ricorrente ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
          {form.ricorrente && (
            <div className="mt-3 space-y-3 p-3 bg-pink-50 rounded-xl">
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Importo (€)</label>
                <input type="number" step="0.01" value={form.importo_ricorrente} onChange={e => update('importo_ricorrente', e.target.value)} placeholder="es. 13.99"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none" />
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Frequenza</label>
                <div className="flex flex-col gap-2">
                  <div className="flex justify-center gap-2">
                    {[{ id: 'mensile', l: 'Mensile' }, { id: 'bimestrale', l: 'Bimestrale' }, { id: 'trimestrale', l: 'Trimestrale' }].map(f => (
                      <button key={f.id} onClick={() => update('frequenza', f.id)}
                        className={`py-2 px-3 rounded-xl text-xs font-medium border ${form.frequenza === f.id ? 'bg-pink-100 border-pink-300 text-pink-700' : 'border-gray-200 text-gray-600'}`}>{f.l}</button>
                    ))}
                  </div>
                  <div className="flex justify-center gap-2">
                    {[{ id: 'semestrale', l: 'Semestrale' }, { id: 'annuale', l: 'Annuale' }].map(f => (
                      <button key={f.id} onClick={() => update('frequenza', f.id)}
                        className={`py-2 px-3 rounded-xl text-xs font-medium border ${form.frequenza === f.id ? 'bg-pink-100 border-pink-300 text-pink-700' : 'border-gray-200 text-gray-600'}`}>{f.l}</button>
                    ))}
                  </div>
                </div>
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Prossimo addebito</label>
                <input type="date" value={form.prossimo_addebito} onChange={e => update('prossimo_addebito', e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none bg-white text-gray-900"
                  style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
              </div>
              <div><label className="block text-sm font-medium text-gray-700 mb-1">Data fine (opzionale)</label>
                <div className="relative">
                  <input type="date" value={form.data_fine} onChange={e => update('data_fine', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-pink-500 focus:border-transparent outline-none bg-white text-gray-900"
                    style={{ WebkitAppearance: 'none', minHeight: '44px', colorScheme: 'light' }} />
                  {form.data_fine && (
                    <button type="button" onClick={() => update('data_fine', '')} className="absolute right-10 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-gray-100 text-gray-400">
                      <X size={16} />
                    </button>
                  )}
                </div>
                <p className="text-xs text-gray-400 mt-1">{form.categoria === 'finanziamento' ? 'Quando termina il piano di rimborso' : 'Quando scade il contratto'}</p>
              </div>
            </div>
          )}
        </div>
        {/* Abitazione */}
        {abitazioni && abitazioni.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Abitazione</label>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => update('abitazione_id', null)}
                className={`py-2 px-3 rounded-xl text-sm font-medium border transition-colors ${!form.abitazione_id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}
              >
                Nessuna
              </button>
              {abitazioni.map(ab => {
                const iconInfo = getIconaAbitazione(ab.icona)
                const AbIcon = iconInfo.icon
                return (
                  <button
                    key={ab.id}
                    onClick={() => update('abitazione_id', ab.id)}
                    className={`py-2 px-3 rounded-xl text-sm font-medium border transition-colors flex items-center gap-1.5 ${form.abitazione_id === ab.id ? 'bg-bolly-50 border-bolly-300 text-bolly-600' : 'border-gray-200 text-gray-600'}`}
                  >
                    <AbIcon size={14} />
                    {ab.nome}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Note</label>
          <textarea value={form.note} onChange={e => update('note', e.target.value)} rows={2} placeholder="Opzionale"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none resize-none" />
        </div>
      </div>
      <button onClick={handleSave} disabled={saving || !form.fornitore}
        className="w-full py-3 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40">{saving ? 'Salvataggio...' : 'Salva modifiche'}</button>

      {pendingCategoria && (
        <div className="!m-0 fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setPendingCategoria(null)}>
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-gray-900 mb-2">Cambiare categoria?</h3>
            <p className="text-sm text-gray-600 mb-4">
              Questo contratto ha {bolletteCount === 1 ? 'una bolletta collegata' : `${bolletteCount} bollette collegate`}.
              Cambiando categoria, {bolletteCount === 1 ? 'verrà raggruppata' : 'verranno raggruppate'} con la nuova categoria nei riepiloghi.
            </p>
            <div className="flex gap-2">
              <button onClick={() => setPendingCategoria(null)} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
              <button onClick={() => { update('categoria', pendingCategoria); setPendingCategoria(null) }} className="flex-1 py-2.5 rounded-xl bg-bolly-500 text-white text-sm font-medium">Cambia</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ============================================================
// NOTIFICHE (calcolate lato client)
// ============================================================

function Notifiche({ contratti, bollette, dbNotifiche = [], onNotificheLette }) {

  const scadenzeNotifiche = useMemo(() => {
    const list = []
    bollette.filter(b => !b.pagata && b.scadenza && b.stato_elaborazione !== 'comunicazione' && b.stato_elaborazione !== 'errore_parsing').forEach(b => {
      const c = contratti.find(ct => ct.id === b.contratto_id)
      const label = c?.fornitore || b.descrizione_libera || 'Pagamento'
      const giorni = giorniDa(b.scadenza)
      if (giorni >= 0 && giorni <= 7) {
        list.push({ tipo: giorni <= 3 ? 'urgente' : 'promemoria', titolo: giorni === 0 ? 'Scade OGGI' : `Scade tra ${giorni} giorni`, desc: `${label} — ${formatEuro(b.importo)}` })
      } else if (getStatoBolletta(b, c) === 'scaduta') { // le domiciliate passate sono già state addebitate
        list.push({ tipo: 'scaduta', titolo: 'Bolletta scaduta', desc: `${label} — ${formatEuro(b.importo)} (scaduta da ${Math.abs(giorni)} gg)` })
      }
    })
    return list.sort((a, b) => { const p = { scaduta: 0, urgente: 1, promemoria: 2 }; return (p[a.tipo] ?? 9) - (p[b.tipo] ?? 9) })
  }, [contratti, bollette])

  const cfg = { urgente: 'bg-amber-50 border-amber-200 text-amber-600', scaduta: 'bg-red-50 border-red-200 text-red-600', promemoria: 'bg-bolly-50 border-bolly-200 text-bolly-500', broadcast: 'bg-gray-50 border-gray-200 text-gray-600', anomalia_importo: 'bg-corallo-50 border-corallo-200 text-corallo-600' }

  const handleNotificaClick = (n) => {
    if (!n.url) return

    // Marca letta in DB+UI in entrambi i casi (interno/esterno)
    const markRead = () => {
      if (n.id && !n.letta) {
        segnaNotificaLetta(n.id).then(() => {
          const updated = dbNotifiche.map(x => x.id === n.id ? { ...x, letta: true } : x)
          if (onNotificheLette) onNotificheLette(updated)
        }).catch(() => {})
      }
    }

    // Se è una rotta interna a getbolly.app (riepilogo, paywall, ecc.) naviga nella PWA
    // invece di aprire una nuova tab (che su iOS PWA lancia Safari — UX pessima)
    try {
      const u = new URL(n.url, window.location.origin)
      const sameOrigin = u.origin === window.location.origin || u.hostname === 'getbolly.app'
      if (sameOrigin) {
        // Spingi i query param nella location: gli useEffect di App (checkRiepilogoUrl,
        // checkPaywallUrl, ecc.) intercettano e fanno setScreen senza ricaricare.
        const target = u.pathname + u.search + u.hash
        window.history.pushState({}, '', target)
        window.dispatchEvent(new PopStateEvent('popstate'))
        // Fallback: forza una rilettura dei param anche per chi ascolta focus/visibilitychange
        window.dispatchEvent(new Event('focus'))
        markRead()
        return
      }
    } catch (_) { /* URL malformata: cade in window.open */ }

    window.open(n.url, '_blank')
    markRead()
  }

  const handleDeleteNotifica = (e, id) => {
    e.stopPropagation()
    deleteNotifica(id).then(() => {
      const updated = dbNotifiche.filter(x => x.id !== id)
      if (onNotificheLette) onNotificheLette(updated)
    }).catch(() => {})
  }

  const avvisi = dbNotifiche.map(n => ({
      id: n.id,
      tipo: n.tipo === 'broadcast' ? 'broadcast' : (n.tipo || 'promemoria'),
      titolo: n.titolo,
      desc: n.messaggio,
      url: n.url,
      letta: n.letta,
      created_at: n.created_at
    }))

  const scheda = (n, i) => (
    <Card key={n.id || `scad-${i}`} className={`p-4 ${cfg[n.tipo] || cfg.promemoria} ${n.url ? 'cursor-pointer active:scale-[0.98] transition-transform' : ''} ${n.letta === false ? 'ring-2 ring-bolly-300' : ''}`}
      onClick={n.url ? () => handleNotificaClick(n) : undefined}>
      <div className="flex items-start gap-3">
        {n.tipo === 'broadcast' ? <MessageCircle size={20} className="mt-0.5" aria-hidden="true" /> : <AlertTriangle size={20} className="mt-0.5" aria-hidden="true" />}
        <div className="flex-1">
          {n.letta === false && <span className="sr-only">Non letta. </span>}
          <p className="font-medium text-gray-900">{n.titolo}</p>
          <p className="text-sm text-gray-600 mt-0.5">{n.desc}</p>
          {n.url && n.url !== '/' && <p className="text-xs text-bolly-500 mt-1 font-medium"><span className="lg:hidden">Tocca per aprire</span><span className="hidden lg:inline">Apri</span> →</p>}
        </div>
        {n.created_at && <span className="hidden lg:block text-xs text-gray-500 mt-1 shrink-0">{formatData(n.created_at)}</span>}
        {n.id && <button onClick={(e) => handleDeleteNotifica(e, n.id)} aria-label="Elimina notifica" className="p-1 rounded-lg hover:bg-black/10 shrink-0"><X size={16} className="text-gray-400" aria-hidden="true" /></button>}
      </div>
    </Card>
  )

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-1.5">
        <h1 className="text-2xl font-bold text-gray-900">Notifiche</h1>
        <TooltipContestuale
          titolo="Notifiche"
          descrizione="Promemoria automatici di Bolly: scadenze in arrivo, traguardi sbloccati, comunicazioni dei tuoi fornitori e novità dell'app."
          cose={[
            "Il bordo teal indica una notifica non ancora letta",
            "Tocca una notifica per aprire la sezione collegata",
            "Premi la X a destra per eliminarla",
            "Le notifiche push arrivano anche fuori dall'app, se le hai attivate"
          ]}
        />
      </div>
      {avvisi.length + scadenzeNotifiche.length === 0 ? (
        <div className="text-center py-12"><Bell size={40} className="text-gray-300 mx-auto mb-3" aria-hidden="true" /><p className="text-gray-400">Nessuna notifica</p></div>
      ) : (
        <div className="flex flex-col gap-2 lg:grid lg:grid-cols-2 lg:gap-6 lg:items-start">
          <section className="contents lg:block lg:space-y-2 lg:order-2">
            <h2 className="hidden lg:block font-semibold text-gray-900">Avvisi e novità</h2>
            {avvisi.map(scheda)}
            {avvisi.length === 0 && <p className="hidden lg:block text-sm text-gray-500">Nessun avviso</p>}
          </section>
          <section className="contents lg:block lg:space-y-2">
            <h2 className="hidden lg:block font-semibold text-gray-900">Scadenze</h2>
            {scadenzeNotifiche.map(scheda)}
            {scadenzeNotifiche.length === 0 && <p className="hidden lg:block text-sm text-gray-500">Nessuna scadenza nei prossimi 7 giorni</p>}
          </section>
        </div>
      )}
    </div>
  )
}

// ============================================================
// CALENDARIO
// ============================================================

// ============================================================
// FORM SPESA GIORNALIERA
// ============================================================

function FormSpesa({ onSave, onBack, dataPrecompilata, pianoInfo, onShowPaywall }) {
  const now = new Date()
  const oggi = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`
  const [importo, setImporto] = useState('')
  const [categoria, setCategoria] = useState('')
  const [descrizione, setDescrizione] = useState('')
  const [data, setData] = useState(dataPrecompilata || oggi)
  const [saving, setSaving] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const importoRef = useRef(null)
  const fileInputRef = useRef(null)
  // Split inline
  const [wantSplit, setWantSplit] = useState(false)
  const [splitAmici, setSplitAmici] = useState([]) // lista amici caricati
  const [splitContattiEsterni, setSplitContattiEsterni] = useState([])
  const [splitSelected, setSplitSelected] = useState([]) // amici selezionati per lo split
  const [splitLoading, setSplitLoading] = useState(false)

  useEffect(() => { if (!scanning) importoRef.current?.focus() }, [scanning])

  // Carica amici quando attivi il toggle split
  useEffect(() => {
    if (wantSplit && splitAmici.length === 0 && splitContattiEsterni.length === 0) {
      setSplitLoading(true)
      Promise.all([getAmici().catch(() => []), getContattiEsterni().catch(() => [])])
        .then(([a, ce]) => { setSplitAmici(a); setSplitContattiEsterni(ce); setSplitLoading(false) })
    }
  }, [wantSplit])

  const handleScanScontrino = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return

    setScanning(true)
    setScanError('')

    try {
      // Comprimi l'immagine prima dell'invio
      const compressedBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = (ev) => {
          const img = new Image()
          img.onload = () => {
            const canvas = document.createElement('canvas')
            const MAX_SIZE = 1024
            let w = img.width, h = img.height
            if (w > h && w > MAX_SIZE) { h = h * MAX_SIZE / w; w = MAX_SIZE }
            else if (h > MAX_SIZE) { w = w * MAX_SIZE / h; h = MAX_SIZE }
            canvas.width = w
            canvas.height = h
            const ctx = canvas.getContext('2d')
            ctx.drawImage(img, 0, 0, w, h)
            resolve(canvas.toDataURL('image/jpeg', 0.8))
          }
          img.onerror = reject
          img.src = ev.target.result
        }
        reader.onerror = reject
        reader.readAsDataURL(file)
      })

      // Invia alla Edge Function
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch('https://iimzetvymamadclfblgy.supabase.co/functions/v1/ocr-scontrino', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ image_base64: compressedBase64 }),
      })

      const result = await res.json()

      if (!res.ok) {
        throw new Error(result.error || 'Errore nella scansione')
      }

      // Pre-compila i campi
      if (result.importo) setImporto(String(result.importo))
      if (result.categoria_suggerita) setCategoria(result.categoria_suggerita)
      if (result.descrizione_suggerita) setDescrizione(result.descrizione_suggerita)
      if (result.data) setData(result.data)
      if (window.posthog) window.posthog.capture('ocr_scontrino', { successo: true })

    } catch (err) {
      console.error('Errore OCR:', err)
      setScanError('Non sono riuscito a leggere lo scontrino. Riprova con una foto più nitida.')
    }

    setScanning(false)
    // Reset file input per permettere nuovo scan
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const toggleSplitSelect = (p) => {
    const key = p.tipo + '_' + p.id
    if (splitSelected.find(s => s.tipo + '_' + s.id === key)) {
      setSplitSelected(splitSelected.filter(s => s.tipo + '_' + s.id !== key))
    } else {
      setSplitSelected([...splitSelected, p])
    }
  }

  const handleSave = async () => {
    if (!importo || !categoria) return
    setSaving(true)
    try {
      const spesaSalvata = await onSave({ importo: parseFloat(importo), categoria, descrizione: descrizione || null, data })
      // Se split attivo, crea lo split sulla spesa appena salvata
      if (wantSplit && splitSelected.length > 0 && spesaSalvata?.id) {
        const importoNum = parseFloat(importo)
        const numPartecipanti = splitSelected.length + 1
        const importoPerPersona = Math.round((importoNum / numPartecipanti) * 100) / 100
        const partecipanti = splitSelected.map(s => ({
          user_id: s.user_id || null,
          contatto_esterno_id: s.contatto_esterno_id || null,
          nome: s.nome,
          importo: importoPerPersona,
        }))
        await createSplit({
          tipo: 'spesa',
          riferimento_id: spesaSalvata.id,
          importo_totale: importoNum,
          divisione: 'uguale',
          nota: descrizione || null,
        }, partecipanti)
        if (window.posthog) window.posthog.capture('split_creato', { tipo: 'spesa', divisione: 'uguale', partecipanti: partecipanti.length, fonte: 'form_spesa' })
      }
      onBack()
    } catch (e) { console.error('Errore salvataggio spesa:', e) }
    setSaving(false)
  }

  const SpesaIconMap = { ShoppingCart, Car, Gamepad2, Heart, Home, Shirt, UtensilsCrossed, Split, MoreHorizontal }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={20} /></button>
        <h1 className="text-xl font-bold text-gray-900">Registra spesa</h1>
      </div>

      {/* Bottone Scansiona Scontrino */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleScanScontrino}
        className="hidden"
      />
      <button
        onClick={() => {
          // Scansione scontrini = funzione Premium (decisione 6 nov 2026). In beta è sbloccata per tutti.
          if (pianoInfo && !pianoInfo.isPremium) { if (onShowPaywall) onShowPaywall(); return }
          fileInputRef.current?.click()
        }}
        disabled={scanning}
        className="w-full py-3.5 bg-gradient-to-r from-amber-500 to-orange-500 text-white font-semibold rounded-xl active:scale-[0.98] transition-all flex items-center justify-center gap-2.5 shadow-sm disabled:opacity-60"
      >
        {scanning ? (
          <>
            <Loader2 size={20} className="animate-spin" />
            Analizzo lo scontrino...
          </>
        ) : (
          <>
            <Camera size={20} />
            Scansiona scontrino
          </>
        )}
      </button>

      {scanError && (
        <div className="flex items-start gap-2 p-3 bg-red-50 text-red-700 text-sm rounded-xl">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          {scanError}
        </div>
      )}

      <Card className="p-5 space-y-4 overflow-hidden">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Importo</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-medium">€</span>
            <input
              ref={importoRef}
              type="number"
              inputMode="decimal"
              step="0.01"
              value={importo}
              onChange={e => setImporto(e.target.value)}
              placeholder="0,00"
              className="w-full pl-8 pr-3 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-lg font-semibold"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Categoria</label>
          <div className="grid grid-cols-4 gap-2">
            {CATEGORIE_SPESE.filter(cat => cat.id !== 'split').map(cat => {
              const Icon = SpesaIconMap[cat.icon] || Package
              return (
                <button
                  key={cat.id}
                  onClick={() => setCategoria(cat.id)}
                  className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 transition-all ${
                    categoria === cat.id ? 'border-bolly-500 bg-bolly-50' : 'border-gray-100 bg-white hover:border-gray-200'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <Icon size={18} style={{ color: cat.color }} />
                  </div>
                  <span className="text-xs font-medium text-gray-700 text-center leading-tight">{cat.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Descrizione <span className="text-gray-400 font-normal">(opzionale)</span></label>
          <input
            type="text"
            value={descrizione}
            onChange={e => setDescrizione(e.target.value)}
            placeholder="es. Spesa al supermercato"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Data</label>
          <input
            type="date"
            value={data}
            onChange={e => setData(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none"
            style={{ WebkitAppearance: 'none', MozAppearance: 'none', appearance: 'none' }}
          />
        </div>
      </Card>

      {/* Toggle Dividi con amici */}
      {importo && parseFloat(importo) > 0 && (
        <Card className="p-4">
          <button
            onClick={() => { setWantSplit(!wantSplit); if (wantSplit) setSplitSelected([]) }}
            className="w-full flex items-center justify-between"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-purple-100 rounded-xl flex items-center justify-center">
                <Split size={20} className="text-purple-600" />
              </div>
              <div className="text-left">
                <p className="text-sm font-semibold text-gray-900">Dividi con amici</p>
                <p className="text-xs text-gray-500">Crea uno split in parti uguali</p>
              </div>
            </div>
            <div className={`w-12 h-7 rounded-full transition-colors flex items-center px-0.5 ${wantSplit ? 'bg-bolly-500' : 'bg-gray-200'}`}>
              <div className={`w-6 h-6 bg-white rounded-full shadow transition-transform ${wantSplit ? 'translate-x-5' : ''}`} />
            </div>
          </button>

          {wantSplit && (
            <div className="mt-4 space-y-2">
              {splitLoading ? (
                <div className="flex items-center justify-center py-4">
                  <Loader2 size={20} className="animate-spin text-bolly-500" />
                </div>
              ) : (() => {
                const tuttiSplitAmici = [
                  ...splitAmici.map(a => ({ tipo: 'bolly', id: a.id, user_id: a.amico_id, contatto_esterno_id: null, nome: a.amico_nome })),
                  ...splitContattiEsterni.map(c => ({ tipo: 'esterno', id: c.id, user_id: null, contatto_esterno_id: c.id, nome: c.nome })),
                ]
                if (tuttiSplitAmici.length === 0) return (
                  <p className="text-xs text-gray-500 text-center py-2">Nessun amico. Aggiungine dal Menu → I miei amici.</p>
                )
                const numP = splitSelected.length + 1
                const quota = numP > 1 ? Math.round((parseFloat(importo) / numP) * 100) / 100 : 0
                return (
                  <>
                    {tuttiSplitAmici.map(a => {
                      const key = a.tipo + '_' + a.id
                      const isSel = splitSelected.find(s => s.tipo + '_' + s.id === key)
                      return (
                        <div
                          key={key}
                          onClick={() => toggleSplitSelect(a)}
                          className={`flex items-center gap-3 p-2.5 rounded-xl cursor-pointer transition-all ${isSel ? 'bg-bolly-50 ring-2 ring-bolly-400' : 'hover:bg-gray-50'}`}
                        >
                          <div className={`w-9 h-9 rounded-full flex items-center justify-center ${a.tipo === 'bolly' ? '' : 'bg-gray-200'}`}
                            style={a.tipo === 'bolly' ? { background: 'linear-gradient(145deg, #00897B, #00695C)' } : {}}>
                            <span className={`font-semibold ${a.tipo === 'bolly' ? 'text-white font-pacifico' : 'text-gray-500'}`}>
                              {a.nome?.[0]?.toUpperCase() || '?'}
                            </span>
                          </div>
                          <p className="flex-1 text-sm font-medium text-gray-900">{a.nome}</p>
                          <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${isSel ? 'bg-bolly-500 border-bolly-500' : 'border-gray-300'}`}>
                            {isSel && <Check size={12} className="text-white" />}
                          </div>
                        </div>
                      )
                    })}
                    {splitSelected.length > 0 && (
                      <div className="mt-2 p-3 bg-purple-50 rounded-xl">
                        <p className="text-xs font-semibold text-purple-700">
                          Diviso in {numP}: {formatEuro(quota)} a testa
                        </p>
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
          )}
        </Card>
      )}

      <button
        onClick={handleSave}
        disabled={!importo || !categoria || saving}
        className="w-full py-3.5 bg-bolly-500 text-white font-semibold rounded-xl disabled:opacity-40 active:scale-[0.98] transition-transform flex items-center justify-center gap-2"
      >
        {saving ? <Loader2 size={20} className="animate-spin" /> : <Check size={20} />}
        {saving ? 'Salvataggio...' : wantSplit && splitSelected.length > 0 ? 'Salva e dividi' : 'Salva spesa'}
      </button>
    </div>
  )
}

// ============================================================
// FORM MODIFICA SPESA
// ============================================================

function FormModificaSpesa({ spesa, onSave, onBack }) {
  const isEntrata = spesa.tipo === 'entrata'
  const [importo, setImporto] = useState(String(spesa.importo))
  const [categoria, setCategoria] = useState(spesa.categoria)
  const [descrizione, setDescrizione] = useState(spesa.descrizione || '')
  const [data, setData] = useState(spesa.data)
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    if (!importo || !categoria) return
    setSaving(true)
    try {
      await onSave(spesa.id, { importo: parseFloat(importo), categoria, descrizione: descrizione || null, data })
      onBack()
    } catch (e) { console.error('Errore modifica:', e) }
    setSaving(false)
  }

  const SpesaIconMap = { ShoppingCart, Car, Gamepad2, Heart, Home, Shirt, UtensilsCrossed, Split, MoreHorizontal }
  const EntrataIconMap = { Banknote, Home, RotateCcw, Gift, Landmark, MoreHorizontal }
  const categorie = isEntrata ? CATEGORIE_ENTRATE : CATEGORIE_SPESE
  const iconMap = isEntrata ? EntrataIconMap : SpesaIconMap
  const accentColor = isEntrata ? 'green' : 'bolly'

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={20} /></button>
        <h1 className="text-xl font-bold text-gray-900">{isEntrata ? 'Modifica entrata' : 'Modifica spesa'}</h1>
      </div>

      <Card className="p-5 space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Importo</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-medium">€</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              value={importo}
              onChange={e => setImporto(e.target.value)}
              placeholder="0,00"
              className={`w-full pl-8 pr-3 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-${accentColor}-500 focus:border-transparent outline-none text-lg font-semibold`}
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Categoria</label>
          <div className={`grid ${isEntrata ? 'grid-cols-3' : 'grid-cols-4'} gap-2`}>
            {categorie.map(cat => {
              const Icon = iconMap[cat.icon] || Package
              return (
                <button
                  key={cat.id}
                  onClick={() => setCategoria(cat.id)}
                  className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 transition-all ${
                    categoria === cat.id
                      ? isEntrata ? 'border-green-500 bg-green-50' : 'border-bolly-500 bg-bolly-50'
                      : 'border-gray-100 bg-white hover:border-gray-200'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <Icon size={18} style={{ color: cat.color }} />
                  </div>
                  <span className="text-xs font-medium text-gray-700 text-center leading-tight">{cat.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Descrizione <span className="text-gray-400 font-normal">(opzionale)</span></label>
          <input
            type="text"
            value={descrizione}
            onChange={e => setDescrizione(e.target.value)}
            placeholder={isEntrata ? 'es. Stipendio marzo' : 'es. Spesa al supermercato'}
            className={`w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-${accentColor}-500 focus:border-transparent outline-none`}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Data</label>
          <input
            type="date"
            value={data}
            onChange={e => setData(e.target.value)}
            className={`w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-${accentColor}-500 focus:border-transparent outline-none`}
          />
        </div>
      </Card>

      <button
        onClick={handleSave}
        disabled={!importo || !categoria || saving}
        className={`w-full py-3.5 ${isEntrata ? 'bg-green-500' : 'bg-bolly-500'} text-white font-semibold rounded-xl disabled:opacity-40 active:scale-[0.98] transition-transform flex items-center justify-center gap-2`}
      >
        {saving ? <Loader2 size={20} className="animate-spin" /> : <Check size={20} />}
        {saving ? 'Salvataggio...' : 'Salva modifiche'}
      </button>
    </div>
  )
}

// ============================================================
// FORM ENTRATA
// ============================================================

function FormEntrata({ onSave, onBack, dataPrecompilata }) {
  const now = new Date()
  const oggi = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`
  const [importo, setImporto] = useState('')
  const [categoria, setCategoria] = useState('')
  const [descrizione, setDescrizione] = useState('')
  const [data, setData] = useState(dataPrecompilata || oggi)
  const [saving, setSaving] = useState(false)
  const importoRef = useRef(null)

  useEffect(() => { importoRef.current?.focus() }, [])

  const handleSave = async () => {
    if (!importo || !categoria) return
    setSaving(true)
    try {
      await onSave({ importo: parseFloat(importo), categoria, descrizione: descrizione || null, data, tipo: 'entrata' })
      onBack()
    } catch (e) { console.error('Errore salvataggio entrata:', e) }
    setSaving(false)
  }

  const EntrataIconMap = { Banknote, Home, RotateCcw, Gift, Landmark, MoreHorizontal }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={20} /></button>
        <h1 className="text-xl font-bold text-gray-900">Registra entrata</h1>
      </div>

      <Card className="p-5 space-y-4 overflow-hidden">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Importo</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-medium">€</span>
            <input
              ref={importoRef}
              type="number"
              inputMode="decimal"
              step="0.01"
              value={importo}
              onChange={e => setImporto(e.target.value)}
              placeholder="0,00"
              className="w-full pl-8 pr-3 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-green-500 focus:border-transparent outline-none text-lg font-semibold"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Categoria</label>
          <div className="grid grid-cols-3 gap-2">
            {CATEGORIE_ENTRATE.map(cat => {
              const Icon = EntrataIconMap[cat.icon] || Package
              return (
                <button
                  key={cat.id}
                  onClick={() => setCategoria(cat.id)}
                  className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 transition-all ${
                    categoria === cat.id ? 'border-green-500 bg-green-50' : 'border-gray-100 bg-white hover:border-gray-200'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <Icon size={18} style={{ color: cat.color }} />
                  </div>
                  <span className="text-xs font-medium text-gray-700 text-center leading-tight">{cat.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Descrizione <span className="text-gray-400 font-normal">(opzionale)</span></label>
          <input
            type="text"
            value={descrizione}
            onChange={e => setDescrizione(e.target.value)}
            placeholder="es. Stipendio marzo"
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-green-500 focus:border-transparent outline-none"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Data</label>
          <input
            type="date"
            value={data}
            onChange={e => setData(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-green-500 focus:border-transparent outline-none"
            style={{ WebkitAppearance: 'none', MozAppearance: 'none', appearance: 'none' }}
          />
        </div>
      </Card>

      <button
        onClick={handleSave}
        disabled={!importo || !categoria || saving}
        className="w-full py-3.5 bg-green-500 text-white font-semibold rounded-xl disabled:opacity-40 active:scale-[0.98] transition-transform flex items-center justify-center gap-2"
      >
        {saving ? <Loader2 size={20} className="animate-spin" /> : <Check size={20} />}
        {saving ? 'Salvataggio...' : 'Salva entrata'}
      </button>
    </div>
  )
}

// ============================================================
// LISTA SPESE (schermata "Vedi tutte")
// ============================================================

function ListaSpese({ spese, onBack, onDelete }) {
  const [deletingId, setDeletingId] = useState(null)

  const spesePerMese = useMemo(() => {
    const mappa = {}
    spese.forEach(s => {
      const d = new Date(s.data)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const label = d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })
      if (!mappa[key]) mappa[key] = { label, items: [], totale: 0 }
      mappa[key].items.push(s)
      if (s.tipo !== 'entrata') mappa[key].totale += Number(s.importo)
    })
    return Object.entries(mappa).sort((a, b) => b[0].localeCompare(a[0]))
  }, [spese])

  const SpesaIconMap = { ShoppingCart, Car, Gamepad2, Heart, Home, Shirt, UtensilsCrossed, Split, MoreHorizontal }
  const EntrataIconMap = { Banknote, Home, RotateCcw, Gift, Landmark, MoreHorizontal }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={20} /></button>
        <h1 className="text-xl font-bold text-gray-900">Tutti i movimenti</h1>
        <TooltipContestuale
          titolo="Tutti i movimenti"
          descrizione="Cronologia completa di spese ed entrate registrate giorno per giorno. Qui non vedi le bollette: quelle stanno nei contratti."
          cose={[
            "Lista ordinata per mese, dalla più recente",
            "Premi il cestino per eliminare una voce",
            "Aggiungi nuove voci con il pulsante Aggiungi"
          ]}
        />
      </div>

      {spesePerMese.length === 0 && (
        <Card className="p-8 text-center">
          <Wallet size={32} className="text-gray-300 mx-auto mb-2" />
          <p className="text-gray-400">Nessun movimento registrato</p>
        </Card>
      )}

      {spesePerMese.map(([key, { label, items, totale }]) => (
        <div key={key}>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">{label}</h2>
            <span className="text-sm font-bold text-gray-700">Spese {formatEuro(totale)}</span>
          </div>
          <Card className="divide-y divide-gray-50">
            {items.map(s => {
              const isEntrata = s.tipo === 'entrata'
              const cat = isEntrata ? getCategoriaEntrata(s.categoria) : getCategoriaSpesa(s.categoria)
              const Icon = isEntrata ? (EntrataIconMap[cat.icon] || Package) : (SpesaIconMap[cat.icon] || Package)
              return (
                <div key={s.id} className="flex items-center gap-3 p-3.5">
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <Icon size={18} style={{ color: cat.color }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">{s.descrizione || cat.label}</p>
                    <p className="text-xs text-gray-500">{formatData(s.data)}</p>
                  </div>
                  <p className={`text-sm font-semibold ${isEntrata ? 'text-green-600' : 'text-gray-900'}`}>{isEntrata ? '+' : ''}{formatEuro(s.importo)}</p>
                  <button onClick={() => setDeletingId(s.id)} className="p-1.5 rounded-lg hover:bg-red-50 text-gray-300 hover:text-red-500 transition-colors">
                    <Trash2 size={16} />
                  </button>
                </div>
              )
            })}
          </Card>
        </div>
      ))}

      {deletingId && (
        <div className="!m-0 fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setDeletingId(null)}>
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full space-y-3" onClick={e => e.stopPropagation()}>
            <p className="font-semibold text-gray-900">Eliminare la spesa?</p>
            <p className="text-sm text-gray-600">Questa azione non si può annullare.</p>
            <div className="flex gap-2 pt-1">
              <button onClick={() => setDeletingId(null)} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
              <button onClick={() => { onDelete(deletingId); setDeletingId(null) }} className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-medium">Elimina</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const MESI = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre']
const GIORNI_SETT = ['L','M','M','G','V','S','D']

// Donut a cerchio con totale + nome mese al centro. Senza dipendenze esterne.
function DonutCategorie({ data, totale, label, formatEuro }) {
  const size = 168
  const strokeWidth = 22
  const radius = (size - strokeWidth) / 2
  const cx = size / 2
  const cy = size / 2
  const circumference = 2 * Math.PI * radius

  let offsetAcc = 0
  const segments = data.map(d => {
    const perc = totale > 0 ? (d.value / totale) : 0
    const dash = perc * circumference
    const seg = { ...d, dash, offset: offsetAcc }
    offsetAcc += dash
    return seg
  })

  const totaleStr = totale > 0 ? formatEuro(totale) : '—'
  const fontSizeNum = totaleStr.length > 10 ? 13 : totaleStr.length > 8 ? 15 : 17

  return (
    <div className="flex justify-center py-1">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={cx} cy={cy} r={radius} fill="none" stroke="#f3f4f6" strokeWidth={strokeWidth} />
        {totale > 0 && segments.map(s => (
          <circle
            key={s.id}
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke={s.color}
            strokeWidth={strokeWidth}
            strokeDasharray={`${s.dash} ${circumference}`}
            strokeDashoffset={-s.offset}
            transform={`rotate(-90 ${cx} ${cy})`}
          />
        ))}
        <text x={cx} y={cy - 2} textAnchor="middle" fontSize={fontSizeNum} fontWeight="700" fill="#111827">{totaleStr}</text>
        <text x={cx} y={cy + 16} textAnchor="middle" fontSize="11" fill="#6b7280">{label}</text>
      </svg>
    </div>
  )
}

function Calendario({ bollette, contratti, spese, onSelectContratto, onAggiungiSpesa, pianoInfo = { isPremium: true }, onShowPaywall }) {
  const oggi = new Date()
  const [meseCorrente, setMeseCorrente] = useState(oggi.getMonth())
  const [annoCorrente, setAnnoCorrente] = useState(oggi.getFullYear())
  const [giornoSelezionato, setGiornoSelezionato] = useState(() => window.matchMedia('(min-width: 1024px)').matches ? oggi.getDate() : null) // da computer il dettaglio sta a lato: si parte da oggi
  const [previsioneEspansa, setPrevisioneEspansa] = useState(null)

  const mesePrecedente = () => {
    if (meseCorrente === 0) { setMeseCorrente(11); setAnnoCorrente(a => a - 1) }
    else setMeseCorrente(m => m - 1)
    setGiornoSelezionato(null)
  }
  const meseSuccessivo = () => {
    if (meseCorrente === 11) { setMeseCorrente(0); setAnnoCorrente(a => a + 1) }
    else setMeseCorrente(m => m + 1)
    setGiornoSelezionato(null)
  }

  const giorniNelMese = new Date(annoCorrente, meseCorrente + 1, 0).getDate()
  let primoGiorno = new Date(annoCorrente, meseCorrente, 1).getDay()
  primoGiorno = primoGiorno === 0 ? 6 : primoGiorno - 1

  const bollettePerGiorno = useMemo(() => {
    const mappa = {}
    bollette.forEach(b => {
      if (!b.scadenza || b.stato_elaborazione === 'errore_parsing' || b.stato_elaborazione === 'comunicazione') return
      const d = new Date(b.scadenza)
      if (d.getMonth() === meseCorrente && d.getFullYear() === annoCorrente) {
        const g = d.getDate()
        if (!mappa[g]) mappa[g] = []
        const contratto = contratti.find(c => c.id === b.contratto_id)
        mappa[g].push({ ...b, contratto })
      }
    })
    // Proiezioni da contratti ricorrenti
    contratti.forEach(c => {
      if (!c.ricorrente || !c.prossimo_addebito || !c.frequenza) return
      const freqMesi = { mensile: 1, bimestrale: 2, trimestrale: 3, semestrale: 6, annuale: 12 }[c.frequenza] || 0
      if (freqMesi === 0) return
      const dataFine = c.data_fine ? new Date(c.data_fine + 'T00:00:00') : null
      let cur = new Date(c.prossimo_addebito + 'T00:00:00')
      // Avanza fino al mese visualizzato
      while (cur < new Date(annoCorrente, meseCorrente, 1)) {
        cur.setMonth(cur.getMonth() + freqMesi)
      }
      // Genera date nel mese visualizzato
      while (cur.getMonth() === meseCorrente && cur.getFullYear() === annoCorrente) {
        if (dataFine && cur > dataFine) break
        const g = cur.getDate()
        const hasReal = mappa[g]?.some(b => b.contratto_id === c.id && !b.proiezione)
        if (!hasReal) {
          if (!mappa[g]) mappa[g] = []
          mappa[g].push({
            proiezione: true,
            contratto: c,
            contratto_id: c.id,
            importo: c.importo_ricorrente,
            scadenza: cur.toISOString().split('T')[0],
          })
        }
        cur.setMonth(cur.getMonth() + freqMesi)
      }
    })
    return mappa
  }, [bollette, contratti, meseCorrente, annoCorrente])

  // Mappa spese per giorno
  const spesePerGiorno = useMemo(() => {
    const mappa = {}
    ;(spese || []).forEach(s => {
      const d = new Date(s.data)
      if (d.getMonth() === meseCorrente && d.getFullYear() === annoCorrente) {
        const g = d.getDate()
        if (!mappa[g]) mappa[g] = []
        mappa[g].push(s)
      }
    })
    return mappa
  }, [spese, meseCorrente, annoCorrente])

  const isOggi = (g) => g === oggi.getDate() && meseCorrente === oggi.getMonth() && annoCorrente === oggi.getFullYear()
  const isDomiciliata = (b) => b.metodo_pagamento === 'rid' || b.contratto?.metodo_pagamento === 'rid' || b.contratto?.domiciliazione

  const celle = []
  const giorniMesePrecedente = new Date(annoCorrente, meseCorrente, 0).getDate()
  for (let i = primoGiorno - 1; i >= 0; i--) celle.push({ giorno: giorniMesePrecedente - i, corrente: false })
  for (let g = 1; g <= giorniNelMese; g++) celle.push({ giorno: g, corrente: true })
  const restanti = 7 - (celle.length % 7)
  if (restanti < 7) for (let i = 1; i <= restanti; i++) celle.push({ giorno: i, corrente: false })

  const bolletteGiornoSelezionato = giornoSelezionato ? (bollettePerGiorno[giornoSelezionato] || []) : []
  const speseGiornoSelezionato = giornoSelezionato ? (spesePerGiorno[giornoSelezionato] || []) : []

  // Statistiche del mese corrente
  const statsMese = useMemo(() => {
    const bolMese = bollette.filter(b => {
      if (!b.scadenza || b.stato_elaborazione === 'errore_parsing' || b.stato_elaborazione === 'comunicazione') return false
      const d = new Date(b.scadenza)
      return d.getMonth() === meseCorrente && d.getFullYear() === annoCorrente
    })
    const totaleMese = bolMese.reduce((s, b) => s + Number(b.importo || 0), 0)

    // Mese precedente per confronto
    const mesePrev = meseCorrente === 0 ? 11 : meseCorrente - 1
    const annoPrev = meseCorrente === 0 ? annoCorrente - 1 : annoCorrente
    const bolMesePrev = bollette.filter(b => {
      if (!b.scadenza || b.stato_elaborazione === 'errore_parsing' || b.stato_elaborazione === 'comunicazione') return false
      const d = new Date(b.scadenza)
      return d.getMonth() === mesePrev && d.getFullYear() === annoPrev
    })
    const totalePrecedente = bolMesePrev.reduce((s, b) => s + Number(b.importo || 0), 0)

    const variazione = totalePrecedente > 0 ? ((totaleMese - totalePrecedente) / totalePrecedente) * 100 : null

    // Ripartizione per categoria
    const perCategoria = {}
    bolMese.forEach(b => {
      const c = contratti.find(ct => ct.id === b.contratto_id)
      const catId = c?.categoria || 'altro'
      if (!perCategoria[catId]) perCategoria[catId] = 0
      perCategoria[catId] += Number(b.importo || 0)
    })
    const categorieSorted = Object.entries(perCategoria)
      .map(([catId, tot]) => ({ catId, tot, cat: getCategoria(catId) }))
      .sort((a, b) => b.tot - a.tot)

    // Spese giornaliere del mese (solo tipo 'spesa' o senza tipo per retrocompatibilità)
    const speseMese = (spese || []).filter(s => {
      if (s.tipo === 'entrata') return false
      const d = new Date(s.data)
      return d.getMonth() === meseCorrente && d.getFullYear() === annoCorrente
    })
    const totaleSpeseGiornaliere = speseMese.reduce((s, sp) => s + Number(sp.importo || 0), 0)

    // Entrate del mese
    const entrateMese = (spese || []).filter(s => {
      if (s.tipo !== 'entrata') return false
      const d = new Date(s.data)
      return d.getMonth() === meseCorrente && d.getFullYear() === annoCorrente
    })
    const totaleEntrate = entrateMese.reduce((s, e) => s + Number(e.importo || 0), 0)

    // Spese giornaliere mese precedente
    const speseMesePrev = (spese || []).filter(s => {
      if (s.tipo === 'entrata') return false
      const d = new Date(s.data)
      return d.getMonth() === mesePrev && d.getFullYear() === annoPrev
    })
    const totaleSpeseGiornalierePrev = speseMesePrev.reduce((s, sp) => s + Number(sp.importo || 0), 0)

    // Entrate mese precedente
    const entrateMesePrev = (spese || []).filter(s => {
      if (s.tipo !== 'entrata') return false
      const d = new Date(s.data)
      return d.getMonth() === mesePrev && d.getFullYear() === annoPrev
    })
    const totaleEntratePrev = entrateMesePrev.reduce((s, e) => s + Number(e.importo || 0), 0)

    // Ripartizione spese giornaliere per categoria
    const perCategoriaSpese = {}
    speseMese.forEach(s => {
      const catId = s.categoria || 'altro_spesa'
      if (!perCategoriaSpese[catId]) perCategoriaSpese[catId] = 0
      perCategoriaSpese[catId] += Number(s.importo || 0)
    })
    const categorieSpeseSort = Object.entries(perCategoriaSpese)
      .map(([catId, tot]) => ({ catId, tot, cat: getCategoriaSpesa(catId) }))
      .sort((a, b) => b.tot - a.tot)

    // Ripartizione entrate per categoria
    const perCategoriaEntrate = {}
    entrateMese.forEach(s => {
      const catId = s.categoria || 'altro_entrata'
      if (!perCategoriaEntrate[catId]) perCategoriaEntrate[catId] = 0
      perCategoriaEntrate[catId] += Number(s.importo || 0)
    })
    const categorieEntrateSort = Object.entries(perCategoriaEntrate)
      .map(([catId, tot]) => ({ catId, tot, cat: getCategoriaEntrata(catId) }))
      .sort((a, b) => b.tot - a.tot)

    const totaleUscite = totaleMese + totaleSpeseGiornaliere
    const totaleComplessivo = totaleUscite
    const totaleComplessivoPrev = totalePrecedente + totaleSpeseGiornalierePrev
    const variazioneComplessiva = totaleComplessivoPrev > 0 ? ((totaleComplessivo - totaleComplessivoPrev) / totaleComplessivoPrev) * 100 : null
    const bilancio = totaleEntrate - totaleUscite

    return { totaleMese, totalePrecedente, variazione, categorieSorted, numBollette: bolMese.length, totaleSpeseGiornaliere, categorieSpeseSort, numSpese: speseMese.length, totaleComplessivo, variazioneComplessiva, totaleEntrate, totaleEntratePrev, categorieEntrateSort, numEntrate: entrateMese.length, totaleUscite, bilancio }
  }, [bollette, contratti, spese, meseCorrente, annoCorrente])

  // Previsione spese fisse dei prossimi 12 mesi: bollette reali + proiezioni delle ricorrenti.
  // Soglia "mese pesante": +30% sulla media (due livelli — se nessuno sfonda, si evidenzia il più alto in tono tenue).
  const previsione = useMemo(() => {
    const FINESTRA = 12
    const base = new Date(oggi.getFullYear(), oggi.getMonth(), 1)
    const limite = new Date(base.getFullYear(), base.getMonth() + FINESTRA, 1)
    const mesi = []
    for (let i = 0; i < FINESTRA; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() + i, 1)
      mesi.push({ anno: d.getFullYear(), mese: d.getMonth(), totale: 0, voci: [], picco: false })
    }
    const slot = (anno, mese) => mesi.find(m => m.anno === anno && m.mese === mese)

    // Bollette reali già emesse che cadono nella finestra
    bollette.forEach(b => {
      if (!b.scadenza || b.stato_elaborazione === 'errore_parsing' || b.stato_elaborazione === 'comunicazione') return
      const d = new Date(b.scadenza)
      const m = slot(d.getFullYear(), d.getMonth())
      if (!m) return
      const c = contratti.find(ct => ct.id === b.contratto_id)
      const imp = Number(b.importo || 0)
      m.totale += imp
      m.voci.push({ nome: c?.fornitore || b.descrizione_libera || 'Bolletta', importo: imp, reale: true, contrattoId: b.contratto_id })
    })

    // Proiezioni dai contratti ricorrenti (solo dove non c'è già una bolletta reale)
    contratti.forEach(c => {
      if (!c.ricorrente || !c.prossimo_addebito || !c.frequenza) return
      const freqMesi = { mensile: 1, bimestrale: 2, trimestrale: 3, semestrale: 6, annuale: 12 }[c.frequenza] || 0
      if (freqMesi === 0) return
      const dataFine = c.data_fine ? new Date(c.data_fine + 'T00:00:00') : null
      let cur = new Date(c.prossimo_addebito + 'T00:00:00')
      while (cur < base) cur.setMonth(cur.getMonth() + freqMesi)
      while (cur < limite) {
        if (dataFine && cur > dataFine) break
        const m = slot(cur.getFullYear(), cur.getMonth())
        if (m && !m.voci.some(v => v.reale && v.contrattoId === c.id)) {
          const imp = Number(c.importo_ricorrente || 0)
          m.totale += imp
          m.voci.push({ nome: c.fornitore || 'Ricorrente', importo: imp, reale: false, contrattoId: c.id })
        }
        cur.setMonth(cur.getMonth() + freqMesi)
      }
    })

    const media = mesi.reduce((s, m) => s + m.totale, 0) / (mesi.length || 1)
    const soglia = media * 1.3
    let indiceMax = 0
    mesi.forEach((m, i) => {
      if (m.totale > mesi[indiceMax].totale) indiceMax = i
      m.picco = m.totale > 0 && m.totale >= soglia
    })
    return { mesi, media, hasPicco: mesi.some(m => m.picco), indiceMax, maxTot: mesi[indiceMax].totale }
  }, [bollette, contratti])

  return (
    <div className="flex flex-col gap-4 pb-4 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_auto_auto_1fr] lg:items-start">
      <div className="flex items-center justify-between lg:col-span-2 lg:justify-start lg:gap-3">
        <button onClick={mesePrecedente} aria-label="Mese precedente" className="p-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={20} className="text-gray-500" aria-hidden="true" /></button>
        <div className="flex items-center gap-1.5">
          <h1 className="text-lg font-bold text-gray-900">{MESI[meseCorrente]} {annoCorrente}</h1>
          <TooltipContestuale
            titolo="Calendario"
            descrizione="Vista mese a colpo d'occhio: bollette, spese giornaliere e proiezioni di quelle ricorrenti."
            cose={[
              "Verde: bolletta domiciliata (RID, addebito automatico)",
              "Giallo: bolletta da pagare manualmente",
              "Grigio: bolletta ricorrente prevista, non ancora arrivata",
              "Viola: spesa o entrata registrata quel giorno",
              "Scegli un giorno per vedere il dettaglio",
              "Trovi anche il riepilogo del mese con il grafico delle utenze"
            ]}
          />
        </div>
        <button onClick={meseSuccessivo} aria-label="Mese successivo" className="p-2 rounded-xl hover:bg-gray-100"><ChevronRight size={20} className="text-gray-500" aria-hidden="true" /></button>
      </div>

      <div className="contents lg:block lg:space-y-4 lg:col-span-2 xl:col-span-1">
      <Card className="p-3">
        <div className="grid grid-cols-7 mb-2">
          {GIORNI_SETT.map((g, i) => (
            <div key={i} className="text-center text-xs font-medium text-gray-400 py-1">{g}</div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {celle.map((c, i) => {
            const dots = c.corrente ? bollettePerGiorno[c.giorno] : null
            const hasDomiciliata = dots?.some(b => !b.proiezione && isDomiciliata(b))
            const hasManuale = dots?.some(b => !b.proiezione && !isDomiciliata(b))
            const hasProiezione = dots?.some(b => b.proiezione)
            const hasSpese = c.corrente && spesePerGiorno[c.giorno]?.length > 0
            const selezionato = c.corrente && giornoSelezionato === c.giorno
            const numBolGiorno = c.corrente ? (dots?.length || 0) : 0
            const numSpeseGiorno = c.corrente ? (spesePerGiorno[c.giorno]?.length || 0) : 0
            const dettagliLabel = [
              numBolGiorno ? `${numBolGiorno} ${numBolGiorno === 1 ? 'bolletta' : 'bollette'}` : null,
              numSpeseGiorno ? `${numSpeseGiorno} ${numSpeseGiorno === 1 ? 'spesa' : 'spese'}` : null,
            ].filter(Boolean).join(', ')
            // Da computer le caselle mostrano nome e importo al posto dei pallini
            const voci = c.corrente ? [
              ...(dots || []).map(b => ({ nome: b.contratto?.fornitore || b.descrizione_libera || 'Bolletta', importo: b.importo, colore: b.proiezione ? 'bg-gray-100 text-gray-600' : isDomiciliata(b) ? 'bg-bolly-50 text-bolly-700' : 'bg-amber-100 text-amber-800' })),
              ...(spesePerGiorno[c.giorno] || []).map(x => x.tipo === 'entrata'
                ? { nome: x.descrizione || getCategoriaEntrata(x.categoria).label, importo: x.importo, segno: '+', colore: 'bg-green-50 text-green-700' }
                : { nome: x.descrizione || getCategoriaSpesa(x.categoria).label, importo: x.importo, colore: 'bg-social-50 text-social-700' }),
            ] : []
            const ariaLabel = `${c.giorno} ${MESI[meseCorrente].toLowerCase()}${isOggi(c.giorno) ? ', oggi' : ''}${dettagliLabel ? ', ' + dettagliLabel : ''}`
            return (
              <button key={i}
                onClick={() => c.corrente && setGiornoSelezionato(c.giorno === giornoSelezionato ? null : c.giorno)}
                disabled={!c.corrente}
                aria-label={c.corrente ? ariaLabel : undefined}
                aria-pressed={c.corrente ? selezionato : undefined}
                className={`flex flex-col items-center py-1.5 rounded-lg transition-colors lg:min-w-0 lg:min-h-[96px] lg:items-stretch lg:p-1 lg:rounded-none lg:border-t lg:border-gray-100 ${selezionato ? 'bg-bolly-50' : ''} ${c.corrente ? 'cursor-pointer hover:bg-gray-50' : 'cursor-default'}`}
              >
                <span className={`text-sm w-7 h-7 flex items-center justify-center rounded-full ${
                  !c.corrente ? 'text-gray-300' :
                  isOggi(c.giorno) ? 'bg-bolly-500 text-white font-medium' :
                  'text-gray-700'
                }`}>{c.giorno}</span>
                <div className="flex gap-0.5 mt-1 h-1.5 lg:hidden" aria-hidden="true">
                  {hasDomiciliata && <span className="w-1.5 h-1.5 rounded-full bg-bolly-500" />}
                  {hasManuale && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />}
                  {hasProiezione && <span className="w-1.5 h-1.5 rounded-full bg-gray-300" />}
                  {hasSpese && <span className="w-1.5 h-1.5 rounded-full bg-social-400" />}
                </div>
                <div className="hidden lg:block space-y-0.5 mt-0.5 text-left text-xs" aria-hidden="true">
                  {voci.slice(0, voci.length > 2 ? 1 : 2).map((v, k) => (
                    <div key={k} className={`px-1 py-0.5 rounded ${v.colore}`}>
                      <p className="truncate leading-tight">{v.nome}</p>
                      {v.importo ? <p className="truncate leading-tight font-semibold">{v.segno}{formatEuro(v.importo)}</p> : null}
                    </div>
                  ))}
                  {voci.length > 2 && <p className="px-1 text-gray-500">altre {voci.length - 1}</p>}
                </div>
              </button>
            )
          })}
        </div>
      </Card>

      <div className="flex flex-wrap gap-3 px-1">
        <div className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-bolly-500" aria-hidden="true" /><span className="text-xs text-gray-500">Domiciliata (RID)</span></div>
        <div className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" /><span className="text-xs text-gray-500">Manuale</span></div>
        <div className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-gray-300" aria-hidden="true" /><span className="text-xs text-gray-500">Previsto</span></div>
        <div className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-social-400" aria-hidden="true" /><span className="text-xs text-gray-500">Spesa</span></div>
        <div className="hidden lg:flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500" aria-hidden="true" /><span className="text-xs text-gray-500">Entrata</span></div>
      </div>
      </div>

      <div className="contents lg:block lg:space-y-4 lg:col-start-2 lg:row-start-3 lg:row-span-2 xl:row-start-2 xl:row-span-3">
      {/* Scadenze + spese giorno selezionato */}
      {giornoSelezionato && (
        <Card className="p-4">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-medium text-gray-500">{giornoSelezionato} {MESI[meseCorrente].toLowerCase()} {annoCorrente}</p>
            <button
              onClick={() => {
                const dataStr = `${annoCorrente}-${String(meseCorrente + 1).padStart(2, '0')}-${String(giornoSelezionato).padStart(2, '0')}`
                onAggiungiSpesa(dataStr)
              }}
              className="flex items-center gap-1 text-xs font-medium text-bolly-500 px-2 py-1 rounded-lg hover:bg-bolly-50"
            >
              <Plus size={14} aria-hidden="true" /> Spesa
            </button>
          </div>
          {bolletteGiornoSelezionato.length === 0 && speseGiornoSelezionato.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-4">Nessuna scadenza o spesa in questo giorno</p>
          ) : (
            <div className="space-y-3">
              {bolletteGiornoSelezionato.map((b, idx) => {
                const domiciliata = isDomiciliata(b)
                const isProiezione = b.proiezione
                const IconComp = b.contratto ? (IconMap[getCategoria(b.contratto.categoria)?.icon] || Package) : Package
                const cliccabile = !!(b.contratto_id && onSelectContratto)
                const nomeBolletta = b.contratto?.fornitore || b.descrizione_libera || 'Bolletta'
                const apri = () => { if (cliccabile) onSelectContratto(b.contratto_id) }
                return (
                  <div key={b.id || `proj-${b.contratto_id}-${idx}`}
                    className={`flex items-center gap-3 ${cliccabile ? 'cursor-pointer' : ''}`}
                    onClick={apri}
                    {...(cliccabile ? { role: 'button', tabIndex: 0, 'aria-label': `${nomeBolletta}, apri contratto`, onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); apri() } } } : {})}
                  >
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${isProiezione ? 'bg-gray-100 text-gray-500' : domiciliata ? 'bg-bolly-50 text-bolly-600' : 'bg-amber-50 text-amber-600'}`}>
                      <IconComp size={18} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{nomeBolletta}</p>
                      <p className="text-xs text-gray-500">{b.contratto ? getCategoria(b.contratto.categoria)?.label : ''}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold text-gray-900">{b.importo ? formatEuro(b.importo) : '—'}</p>
                      <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${isProiezione ? 'bg-gray-100 text-gray-600' : domiciliata ? 'bg-bolly-50 text-bolly-700' : 'bg-amber-50 text-amber-700'}`}>
                        {isProiezione ? 'Previsto' : (b.metodo_pagamento === 'rid' || b.contratto?.domiciliazione) ? 'RID' : b.metodo_pagamento === 'bollettino' ? 'Bollettino' : 'Manuale'}
                      </span>
                    </div>
                  </div>
                )
              })}
              {speseGiornoSelezionato.length > 0 && bolletteGiornoSelezionato.length > 0 && (
                <div className="border-t border-gray-100 pt-2 mt-2">
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Spese</p>
                </div>
              )}
              {speseGiornoSelezionato.map(s => {
                const entrata = s.tipo === 'entrata'
                const cat = entrata ? getCategoriaEntrata(s.categoria) : getCategoriaSpesa(s.categoria)
                const SpesaIconMap = { ShoppingCart, Car, Gamepad2, Heart, Home, Shirt, UtensilsCrossed, Split, MoreHorizontal, Banknote, RotateCcw, Gift, Landmark }
                const Icon = SpesaIconMap[cat.icon] || Package
                return (
                  <div key={s.id} className="flex items-center gap-3">
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${entrata ? 'bg-green-50' : 'bg-social-50'}`}>
                      <Icon size={18} className={entrata ? 'text-green-600' : 'text-social-600'} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{s.descrizione || cat.label}</p>
                      <p className="text-xs text-gray-500">{cat.label}</p>
                    </div>
                    <p className={`text-sm font-semibold ${entrata ? 'text-green-700' : 'text-gray-900'}`}>{entrata ? '+' : ''}{formatEuro(s.importo)}</p>
                  </div>
                )
              })}
            </div>
          )}
        </Card>
      )}

      {/* Riepilogo mensile */}
      <Card className="p-4">
        <h3 className="text-sm font-semibold text-gray-900 mb-3">Riepilogo {MESI[meseCorrente].toLowerCase()}</h3>
        <div className="flex items-end justify-between mb-3">
          <div>
            <p className="text-2xl font-bold text-gray-900">{formatEuro(statsMese.totaleComplessivo)}</p>
            <p className="text-xs text-gray-500 mt-0.5">{statsMese.numBollette} {statsMese.numBollette === 1 ? 'bolletta' : 'bollette'}{statsMese.numSpese > 0 ? ` · ${statsMese.numSpese} ${statsMese.numSpese === 1 ? 'spesa' : 'spese'}` : ''}{statsMese.numEntrate > 0 ? ` · ${statsMese.numEntrate} ${statsMese.numEntrate === 1 ? 'entrata' : 'entrate'}` : ''}</p>
          </div>
          {statsMese.variazioneComplessiva !== null && (
            <div className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium ${statsMese.variazioneComplessiva > 0 ? 'bg-red-50 text-red-600' : statsMese.variazioneComplessiva < 0 ? 'bg-green-50 text-green-600' : 'bg-gray-50 text-gray-500'}`}>
              <TrendingUp size={12} className={statsMese.variazioneComplessiva < 0 ? 'rotate-180' : ''} aria-hidden="true" />
              {statsMese.variazioneComplessiva > 0 ? '+' : ''}{statsMese.variazioneComplessiva.toFixed(0)}% vs mese prec.
            </div>
          )}
        </div>

        {/* Bilancio entrate/uscite — solo se ci sono entrate */}
        {statsMese.totaleEntrate > 0 && (
          <div className={`rounded-xl p-3 mb-3 ${statsMese.bilancio >= 0 ? 'bg-green-50' : 'bg-red-50'}`}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-green-600">Entrate</span>
              <span className="text-sm font-bold text-green-700">+{formatEuro(statsMese.totaleEntrate)}</span>
            </div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-red-600">Uscite</span>
              <span className="text-sm font-bold text-red-700">-{formatEuro(statsMese.totaleUscite)}</span>
            </div>
            <div className="border-t border-gray-200 pt-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-gray-700">Bilancio</span>
              <span className={`text-sm font-bold ${statsMese.bilancio >= 0 ? 'text-green-700' : 'text-red-700'}`}>{statsMese.bilancio >= 0 ? '+' : ''}{formatEuro(statsMese.bilancio)}</span>
            </div>
          </div>
        )}

        {/* Due sotto-totali: Utenze vs Spese quotidiane */}
        {(statsMese.totaleMese > 0 || statsMese.totaleSpeseGiornaliere > 0) && (
          <div className="grid grid-cols-2 gap-2 mb-3">
            <div className="bg-bolly-50 rounded-xl p-3">
              <p className="text-xs text-bolly-600 font-medium">Utenze</p>
              <p className="text-lg font-bold text-bolly-700">{formatEuro(statsMese.totaleMese)}</p>
            </div>
            <div className="bg-social-50 rounded-xl p-3">
              <p className="text-xs text-social-600 font-medium">Spese quotidiane</p>
              <p className="text-lg font-bold text-social-700">{formatEuro(statsMese.totaleSpeseGiornaliere)}</p>
            </div>
          </div>
        )}

        {statsMese.categorieSorted.length > 0 && (
          <div className="pt-3 border-t border-gray-100">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Utenze per categoria</p>
            <DonutCategorie
              data={statsMese.categorieSorted.map(({ catId, tot, cat }) => ({ id: catId, color: cat.color, value: tot }))}
              totale={statsMese.totaleMese}
              label={MESI[meseCorrente]}
              formatEuro={formatEuro}
            />
            <div className="space-y-2 mt-3">
              {statsMese.categorieSorted.map(({ catId, tot, cat }) => {
                const perc = statsMese.totaleMese > 0 ? (tot / statsMese.totaleMese) * 100 : 0
                const IconComp = IconMap[cat.icon] || Package
                return (
                  <div key={catId} className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                      <IconComp size={14} style={{ color: cat.color }} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-gray-700 truncate">{cat.label}</span>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="text-xs text-gray-400">{perc.toFixed(0)}%</span>
                        <span className="text-xs font-semibold text-gray-900">{formatEuro(tot)}</span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
        {statsMese.categorieSpeseSort.length > 0 && (
          <div className="space-y-2 pt-3 mt-1 border-t border-gray-100">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wide">Spese quotidiane per categoria</p>
            {statsMese.categorieSpeseSort.map(({ catId, tot, cat }) => {
              const perc = statsMese.totaleSpeseGiornaliere > 0 ? (tot / statsMese.totaleSpeseGiornaliere) * 100 : 0
              const IconComp = IconMap[cat.icon] || Package
              return (
                <div key={catId} className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <IconComp size={14} style={{ color: cat.color }} aria-hidden="true" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-0.5">
                      <span className="text-xs font-medium text-gray-700 truncate">{cat.label}</span>
                      <span className="text-xs font-semibold text-gray-900">{formatEuro(tot)}</span>
                    </div>
                    <div className="w-full bg-gray-100 rounded-full h-1.5">
                      <div className="h-1.5 rounded-full" style={{ width: `${perc}%`, backgroundColor: cat.color }} />
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {statsMese.categorieEntrateSort.length > 0 && (
          <div className="space-y-2 pt-3 mt-1 border-t border-gray-100">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wide">Entrate per categoria</p>
            {statsMese.categorieEntrateSort.map(({ catId, tot, cat }) => {
              const perc = statsMese.totaleEntrate > 0 ? (tot / statsMese.totaleEntrate) * 100 : 0
              const EntrataIconMap = { Banknote, Home, RotateCcw, Gift, Landmark, MoreHorizontal }
              const IconComp = EntrataIconMap[cat.icon] || Package
              return (
                <div key={catId} className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                    <IconComp size={14} style={{ color: cat.color }} aria-hidden="true" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-0.5">
                      <span className="text-xs font-medium text-gray-700 truncate">{cat.label}</span>
                      <span className="text-xs font-semibold text-green-700">+{formatEuro(tot)}</span>
                    </div>
                    <div className="w-full bg-gray-100 rounded-full h-1.5">
                      <div className="h-1.5 rounded-full" style={{ width: `${perc}%`, backgroundColor: cat.color }} />
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {statsMese.numBollette === 0 && statsMese.numSpese === 0 && statsMese.numEntrate === 0 && (
          <p className="text-xs text-gray-400 text-center py-2">Nessun movimento in questo mese</p>
        )}
      </Card>

      </div>

      {/* Previsione prossimi mesi (spese fisse) — sotto il resoconto mensile */}
      {previsione.maxTot > 0 && (
        <Card className="p-4 lg:col-start-1">
          <div className="flex items-center gap-1.5 mb-3">
            <h3 className="text-sm font-semibold text-gray-900">Prossimi mesi</h3>
            <span className="text-xs text-gray-400">spese fisse previste</span>
          </div>
          <div className="relative">
            <div className={pianoInfo.isPremium ? '' : 'blur-sm select-none pointer-events-none'} aria-hidden={!pianoInfo.isPremium}>
              <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-hide lg:gap-0">
                {previsione.mesi.map((m, i) => {
                  const h = m.totale > 0 ? Math.max(6, Math.round((m.totale / previsione.maxTot) * 88)) : 0
                  const isMaxTenue = !previsione.hasPicco && i === previsione.indiceMax
                  const colore = m.picco ? '#FF7043' : isMaxTenue ? '#00695C' : '#00897B'
                  const sel = previsioneEspansa === i
                  return (
                    <button
                      key={i}
                      onClick={() => { if (!sel) track('previsione_mese_aperto', { mese: i + 1 }); setPrevisioneEspansa(sel ? null : i) }}
                      className={`flex-shrink-0 lg:flex-1 lg:!w-auto lg:min-w-0 flex flex-col items-center gap-1 rounded-lg py-1 ${sel ? 'bg-gray-50' : ''}`}
                      style={{ width: 44 }}
                      aria-label={`${MESI[m.mese]} ${m.anno}: ${formatEuro(m.totale)} previsti`}
                    >
                      <div className="flex items-end" style={{ height: 88 }}>
                        <div style={{ width: 18, height: h, backgroundColor: colore, borderRadius: '3px 3px 0 0' }} />
                      </div>
                      <span className="text-xs" style={{ color: m.picco ? '#C1440E' : '#9ca3af', fontWeight: m.picco ? 500 : 400 }}>{MESI[m.mese].slice(0, 3)}</span>
                    </button>
                  )
                })}
              </div>

              {(() => {
                const top = previsione.mesi[previsione.indiceMax]
                if (!top) return null
                const apri = () => { track('previsione_mese_aperto', { mese: previsione.indiceMax + 1 }); setPrevisioneEspansa(previsione.indiceMax) }
                if (previsione.hasPicco) {
                  return (
                    <button onClick={apri} className="w-full text-left flex items-start gap-2 rounded-xl p-3 mt-1" style={{ backgroundColor: '#FFF1EC' }}>
                      <AlertTriangle size={18} style={{ color: '#FF7043', marginTop: 1 }} aria-hidden="true" />
                      <div>
                        <p className="text-xs font-medium" style={{ color: '#9A3A17' }}>{MESI[top.mese]} sarà il mese più pesante</p>
                        <p className="text-xs mt-0.5" style={{ color: '#B5603F' }}>Circa {formatEuro(top.totale)} — tocca per il dettaglio</p>
                      </div>
                    </button>
                  )
                }
                return (
                  <button onClick={apri} className="w-full text-left flex items-start gap-2 rounded-xl p-3 mt-1 bg-gray-50">
                    <TrendingUp size={18} className="text-bolly-600" style={{ marginTop: 1 }} aria-hidden="true" />
                    <div>
                      <p className="text-xs font-medium text-gray-700">Spese stabili nei prossimi mesi</p>
                      <p className="text-xs text-gray-500 mt-0.5">Il più caro sarà {MESI[top.mese].toLowerCase()} · circa {formatEuro(top.totale)}</p>
                    </div>
                  </button>
                )
              })()}

              {previsioneEspansa !== null && previsione.mesi[previsioneEspansa] && (
                <div className="mt-3 pt-3 border-t border-gray-100">
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">{MESI[previsione.mesi[previsioneEspansa].mese]} {previsione.mesi[previsioneEspansa].anno}</p>
                  <div className="space-y-2">
                    {[...previsione.mesi[previsioneEspansa].voci].sort((a, b) => b.importo - a.importo).map((v, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2">
                        <span className="text-sm text-gray-700 truncate">{v.nome}{!v.reale && <span className="text-xs text-gray-400"> · previsto</span>}</span>
                        <span className="text-sm font-semibold text-gray-900 flex-shrink-0">{formatEuro(v.importo)}</span>
                      </div>
                    ))}
                    {previsione.mesi[previsioneEspansa].voci.length === 0 && (
                      <p className="text-xs text-gray-400">Nessuna spesa fissa prevista questo mese.</p>
                    )}
                  </div>
                </div>
              )}
            </div>
            {!pianoInfo.isPremium && (
              <button onClick={onShowPaywall} className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center rounded-xl" style={{ backgroundColor: 'rgba(245,245,240,0.55)' }} aria-label="Sblocca le previsioni con Premium">
                <div className="w-10 h-10 rounded-full flex items-center justify-center" style={{ backgroundColor: '#00897B' }}>
                  <Lock size={18} className="text-white" aria-hidden="true" />
                </div>
                <p className="text-sm font-semibold text-gray-900">Sblocca le previsioni con Premium</p>
                <p className="text-xs text-gray-500">Scopri quali mesi peseranno di più</p>
              </button>
            )}
          </div>
        </Card>
      )}

      {/* Riepilogo annuale */}
      <Card className="p-4 lg:col-start-1">
        <h3 className="text-sm font-semibold text-gray-900 mb-3">Riepilogo {annoCorrente}</h3>
        {(() => {
          const bolAnno = bollette.filter(b => {
            if (!b.scadenza || b.stato_elaborazione === 'errore_parsing' || b.stato_elaborazione === 'comunicazione') return false
            return new Date(b.scadenza).getFullYear() === annoCorrente
          })
          const totaleAnno = bolAnno.reduce((s, b) => s + Number(b.importo || 0), 0)
          const numBolletteAnno = bolAnno.length

          const bolAnnoPrev = bollette.filter(b => {
            if (!b.scadenza || b.stato_elaborazione === 'errore_parsing' || b.stato_elaborazione === 'comunicazione') return false
            return new Date(b.scadenza).getFullYear() === annoCorrente - 1
          })
          const totaleAnnoPrev = bolAnnoPrev.reduce((s, b) => s + Number(b.importo || 0), 0)
          const varAnno = totaleAnnoPrev > 0 ? ((totaleAnno - totaleAnnoPrev) / totaleAnnoPrev) * 100 : null

          const mediaMensile = numBolletteAnno > 0 ? totaleAnno / (meseCorrente + 1) : 0

          const perCatAnno = {}
          bolAnno.forEach(b => {
            const c = contratti.find(ct => ct.id === b.contratto_id)
            const catId = c?.categoria || 'altro'
            if (!perCatAnno[catId]) perCatAnno[catId] = 0
            perCatAnno[catId] += Number(b.importo || 0)
          })
          const catAnnoSorted = Object.entries(perCatAnno)
            .map(([catId, tot]) => ({ catId, tot, cat: getCategoria(catId) }))
            .sort((a, b) => b.tot - a.tot)

          return (
            <>
              <div className="flex items-end justify-between mb-3">
                <div>
                  <p className="text-2xl font-bold text-gray-900">{formatEuro(totaleAnno)}</p>
                  <p className="text-xs text-gray-500 mt-0.5">{numBolletteAnno} {numBolletteAnno === 1 ? 'bolletta' : 'bollette'} · media {formatEuro(mediaMensile)}/mese</p>
                </div>
                {varAnno !== null && (
                  <div className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium ${varAnno > 0 ? 'bg-red-50 text-red-600' : varAnno < 0 ? 'bg-green-50 text-green-600' : 'bg-gray-50 text-gray-500'}`}>
                    <TrendingUp size={12} className={varAnno < 0 ? 'rotate-180' : ''} aria-hidden="true" />
                    {varAnno > 0 ? '+' : ''}{varAnno.toFixed(0)}% vs {annoCorrente - 1}
                  </div>
                )}
              </div>
              {catAnnoSorted.length > 0 && (
                <div className="space-y-2 pt-3 border-t border-gray-100 lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-x-8 lg:gap-y-2">
                  {catAnnoSorted.map(({ catId, tot, cat }) => {
                    const perc = totaleAnno > 0 ? (tot / totaleAnno) * 100 : 0
                    const IconComp = IconMap[cat.icon] || Package
                    return (
                      <div key={catId} className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '18' }}>
                          <IconComp size={14} style={{ color: cat.color }} aria-hidden="true" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between mb-0.5">
                            <span className="text-xs font-medium text-gray-700 truncate">{cat.label}</span>
                            <span className="text-xs font-semibold text-gray-900">{formatEuro(tot)}</span>
                          </div>
                          <div className="w-full bg-gray-100 rounded-full h-1.5">
                            <div className="h-1.5 rounded-full" style={{ width: `${perc}%`, backgroundColor: cat.color }} />
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
              {numBolletteAnno === 0 && (
                <p className="text-xs text-gray-400 text-center py-2">Nessuna bolletta in questo anno</p>
              )}
            </>
          )
        })()}
      </Card>
    </div>
  )
}

// ============================================================
// STORICO BOLLETTE
// ============================================================

function StoricoBollette({ bollette, contratti, onSelectContratto, onDeleteBolletta }) {
  const [tab, setTab] = useState('bollette')
  const [expandedComm, setExpandedComm] = useState(null)

  const bolletteFull = useMemo(() => {
    return bollette
      .filter(b => b.stato_elaborazione !== 'errore_parsing' && b.stato_elaborazione !== 'comunicazione' && b.fonte !== 'manuale')
      .map(b => ({
        ...b,
        contratto: contratti.find(c => c.id === b.contratto_id) || null
      }))
      .sort((a, b) => {
        const da = a.created_at || a.scadenza || '1970-01-01'
        const db = b.created_at || b.scadenza || '1970-01-01'
        return new Date(db) - new Date(da)
      })
  }, [bollette, contratti])

  const comunicazioni = useMemo(() => {
    return bollette
      .filter(b => b.stato_elaborazione === 'comunicazione')
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
  }, [bollette])

  const formatDataRicezione = (b) => {
    const d = b.created_at ? new Date(b.created_at) : null
    if (!d || isNaN(d)) return null
    return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })
  }

  // Pulisce il testo delle email: HTML grezzo, link duplicati, entità, caratteri invisibili, righe vuote
  const cleanEmailText = (text) => {
    if (!text) return text
    let clean = text
    // 1. Se il testo contiene tag HTML, estrae solo il contenuto testuale
    if (/<[a-z][\s\S]*>/i.test(clean)) {
      // Preserva i link: converte <a href="url">testo</a> in "testo (url)"
      clean = clean.replace(/<a\s+[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, url, label) => {
        const cleanLabel = label.replace(/<[^>]+>/g, '').trim()
        return cleanLabel && cleanLabel !== url ? cleanLabel + ' ' + url : url
      })
      // Aggiunge newline dopo tag blocco (p, div, br, tr, li, h1-h6)
      clean = clean.replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
      clean = clean.replace(/<br\s*\/?>/gi, '\n')
      // Rimuove tutti i tag HTML rimanenti
      clean = clean.replace(/<[^>]+>/g, '')
    }
    // 2. Rimuove link duplicati tipo "www.example.it<http://www.example.it/>"
    clean = clean.replace(/((?:https?:\/\/|www\.)[^\s<>"{}|\\^`[\]()]+)<(https?:\/\/[^>]+)>/g, (match, visibleUrl) => visibleUrl)
    // 3. Rimuove entità HTML invisibili (&zwnj; &nbsp; &shy; &#8204; &#160; ecc.)
    clean = clean.replace(/&(zwnj|nbsp|shy|#8204|#8203|#160|#173|ZeroWidthSpace);?/gi, '')
    // 4. Decodifica entità HTML comuni rimaste (&amp; &lt; &gt; &quot; &apos;)
    clean = clean.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    // 5. Rimuove righe che contengono solo spazi/tab (risultato della pulizia)
    clean = clean.replace(/^[ \t]+$/gm, '')
    // 6. Collassa 3+ righe vuote consecutive in massimo 2
    clean = clean.replace(/\n{3,}/g, '\n\n')
    // 7. Rimuove spazi bianchi a inizio e fine
    clean = clean.trim()
    return clean
  }

  // Estrae i link dal testo dell'email (supporta markdown [testo](url), URL raw, e www.)
  const extractLinks = (text) => {
    if (!text) return []
    const links = []
    // Link markdown: [testo](url)
    const mdRegex = /\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g
    let m
    while ((m = mdRegex.exec(text)) !== null) links.push(m[2])
    // URL raw: http:// o https://
    const rawRegex = /(?<!\()(https?:\/\/[^\s<>"{}|\\^`[\]()]+)/g
    while ((m = rawRegex.exec(text)) !== null) {
      if (!links.includes(m[1])) links.push(m[1])
    }
    // www. senza protocollo
    const wwwRegex = /(?<!\/)(?<!\w)(www\.[^\s<>"{}|\\^`[\]()]+)/g
    while ((m = wwwRegex.exec(text)) !== null) {
      const url = 'http://' + m[1]
      if (!links.includes(url)) links.push(url)
    }
    return links
  }

  // Rileva se una "comunicazione" è in realtà l'avviso di una bolletta da scaricare dal portale
  // (es. Iren: "la tua bolletta è stata emessa, accedi al portale"). Tutto lato client, nessuna AI.
  const rilevaAvvisoBolletta = (c) => {
    const testo = `${c.email_oggetto || ''} ${c.email_riassunto || ''}`.toLowerCase()
    // Escludi marketing/promo (a volte citano "bolletta")
    if (/vinc|gratis|concors|festeggia|regalo|in evidenza|offerta|promo|sconto|newsletter|black friday|saldi|webinar|catalog/i.test(testo)) return { isAvviso: false }
    const parlaDiBolletta = /bolletta|fattura/i.test(testo)
    const cuePortale = /emess|disponibil|pronta|pronto|allegat|scarica|consultar|area clienti|area riservata|accedi|portale|importo/i.test(testo)
    if (!parlaDiBolletta || !cuePortale) return { isAvviso: false }
    // Identifica il fornitore cercando un nome noto nel testo (match a parola intera)
    const parole = ' ' + testo.replace(/[^a-z0-9]+/g, ' ') + ' '
    let fornitore = null
    for (const nome of Object.keys(PORTALI_PAGAMENTO)) {
      const token = nome.toLowerCase().split(' ')[0]
      if (token.length >= 3 && parole.includes(' ' + token + ' ')) { fornitore = nome; break }
    }
    return { isAvviso: true, fornitore, portaleUrl: fornitore ? PORTALI_PAGAMENTO[fornitore] : null }
  }

  // Renderizza testo con link cliccabili inline
  const renderTextWithLinks = (text) => {
    if (!text) return 'Nessun contenuto disponibile'
    // Sostituisce [testo](url) e URL raw con elementi cliccabili
    const parts = []
    let lastIndex = 0
    const combinedRegex = /\[([^\]]*)\]\((https?:\/\/[^)]+)\)|(https?:\/\/[^\s<>"{}|\\^`[\]()]+)|((?<!\/)(?<!\w)www\.[^\s<>"{}|\\^`[\]()]+)/g
    let match
    while ((match = combinedRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(text.substring(lastIndex, match.index))
      }
      const url = match[2] || match[3] || ('http://' + match[4])
      const label = match[1] || match[3] || match[4]
      parts.push(
        <a key={match.index} href={url} target="_blank" rel="noopener noreferrer"
           onClick={(e) => e.stopPropagation()}
           className="text-bolly-600 underline break-all">{label}</a>
      )
      lastIndex = match.index + match[0].length
    }
    if (lastIndex < text.length) parts.push(text.substring(lastIndex))
    return parts
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5">
        <h1 className="text-xl font-bold text-gray-900">Inbox</h1>
        <TooltipContestuale
          titolo="Inbox"
          descrizione="Tutte le bollette ricevute via email o caricate dal tuo dispositivo. Le bollette inserite manualmente non compaiono qui — le trovi nel dettaglio contratto."
          cose={[
            "Tab Bollette: gli importi che ti sono arrivati",
            "Tab Comunicazioni: email di servizio dei fornitori (no bollette)",
            "Tocca una bolletta per aprire il suo contratto",
            "Bolletta sbagliata? Scorri a sinistra per eliminarla, da computer usa il cestino"
          ]}
        />
      </div>

      {/* Tab bollette / comunicazioni */}
      <div className="flex gap-2 lg:max-w-md">
        <button
          onClick={() => setTab('bollette')}
          aria-pressed={tab === 'bollette'}
          className={`flex-1 py-2 rounded-xl text-sm font-semibold transition-all ${
            tab === 'bollette' ? 'bg-bolly-500 text-white' : 'bg-gray-100 text-gray-500'
          }`}
        >
          Bollette ({bolletteFull.length})
        </button>
        <button
          onClick={() => setTab('comunicazioni')}
          aria-pressed={tab === 'comunicazioni'}
          className={`flex-1 py-2 rounded-xl text-sm font-semibold transition-all relative ${
            tab === 'comunicazioni' ? 'bg-bolly-500 text-white' : 'bg-gray-100 text-gray-500'
          }`}
        >
          Comunicazioni ({comunicazioni.length})
        </button>
      </div>

      {tab === 'bollette' && (
        <>
          {bolletteFull.length === 0 ? (
            <Card className="p-6">
              <div className="text-center">
                <div className="w-12 h-12 bg-gray-100 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <Inbox size={24} className="text-gray-400" aria-hidden="true" />
                </div>
                <p className="text-sm text-gray-500">Nessuna bolletta ricevuta</p>
              </div>
            </Card>
          ) : (
            <>
            <InboxComputer bollette={bolletteFull} onSelectContratto={onSelectContratto} onDeleteBolletta={onDeleteBolletta} apriPdf={apriPdf} CategoriaIcon={CategoriaIcon} Badge={Badge} AumentoBadge={AumentoBadge} />
            <div className="space-y-2 lg:hidden">
              {bolletteFull.map(b => {
                const cat = b.contratto ? getCategoria(b.contratto.categoria) : null
                const IconComp = cat ? (IconMap[cat.icon] || Package) : Package
                const iconColor = cat?.color || '#6B7280'
                return (
                  <SwipeableCard key={b.id} className="p-3" onClick={() => { if (b.contratto_id && onSelectContratto) onSelectContratto(b.contratto_id) }}
                    actions={onDeleteBolletta ? [
                      { icon: <Trash2 size={18} className="text-white" aria-hidden="true" />, label: 'Elimina', className: 'bg-red-500 text-white', onPress: () => onDeleteBolletta(b.id) },
                    ] : []}>
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ backgroundColor: iconColor + '18' }}>
                        <IconComp size={20} style={{ color: iconColor }} aria-hidden="true" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate">{b.contratto?.fornitore || b.descrizione_libera || 'Bolletta'}</p>
                        <div className="flex items-center gap-2 mt-0.5">
                          {b.scadenza && <p className="text-xs text-gray-500">Scade il {formatData(b.scadenza)}</p>}
                          <FonteBadge fonte={b.fonte} />
                          <AumentoBadge pct={b.aumento_pct} />
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-bold text-gray-900">{b.importo ? formatEuro(b.importo) : '—'}</p>
                        {b.consumo && b.unita_misura && (
                          <p className="text-xs font-medium text-gray-500 mt-0.5">{Number(b.consumo).toLocaleString('it-IT')} {b.unita_misura}</p>
                        )}
                        {formatDataRicezione(b) && <p className="text-xs text-gray-400 mt-0.5">{formatDataRicezione(b)}</p>}
                      </div>
                    </div>
                  </SwipeableCard>
                )
              })}
            </div>
            </>
          )}
        </>
      )}

      {tab === 'comunicazioni' && (
        <>
          {comunicazioni.length === 0 ? (
            <Card className="p-6">
              <div className="text-center">
                <div className="w-12 h-12 bg-gray-100 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <Mail size={24} className="text-gray-400" aria-hidden="true" />
                </div>
                <p className="text-sm text-gray-500">Nessuna comunicazione ricevuta</p>
              </div>
            </Card>
          ) : (
            <div className="space-y-2 lg:max-w-3xl">
              {comunicazioni.map(c => {
                const isExpanded = expandedComm === c.id
                const cleanedText = cleanEmailText(c.email_riassunto)
                const links = extractLinks(cleanedText)
                const avviso = rilevaAvvisoBolletta(c)
                return (
                  <Card key={c.id} className="p-4" onClick={() => setExpandedComm(isExpanded ? null : c.id)} aria-expanded={isExpanded}>
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-gray-100 shrink-0">
                        <Mail size={20} className="text-gray-500" aria-hidden="true" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-gray-900">{c.email_oggetto || 'Comunicazione'}</p>
                        <p className="text-xs text-gray-400 mt-0.5">{formatDataRicezione(c)}</p>
                        {avviso.isAvviso && (
                          <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-lg" onClick={(e) => e.stopPropagation()}>
                            <p className="text-xs text-amber-800 leading-snug">
                              📄 Sembra l'avviso di una bolletta{avviso.fornitore ? ` di ${avviso.fornitore}` : ''}: il fornitore non ha allegato il PDF.
                            </p>
                            <p className="text-xs text-amber-700 mt-1">Scaricala dal portale e caricala con <span className="font-semibold">➕ Carica PDF</span>.</p>
                            {avviso.portaleUrl && (
                              <a href={avviso.portaleUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 mt-2 text-xs font-semibold text-white bg-bolly-500 px-3 py-1.5 rounded-lg hover:bg-bolly-600 transition-colors">
                                <ExternalLink size={13} aria-hidden="true" /> Apri portale {avviso.fornitore}
                              </a>
                            )}
                          </div>
                        )}
                        {isExpanded && (
                          <div className="mt-3 space-y-3">
                            <p className="text-sm text-gray-600 whitespace-pre-wrap leading-relaxed">{renderTextWithLinks(cleanedText)}</p>
                            {links.length > 0 && (
                              <div className="space-y-2">
                                <p className="text-xs font-semibold text-gray-500 uppercase">Link presenti</p>
                                {links.map((link, i) => (
                                  <a
                                    key={i}
                                    href={link}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="flex items-center gap-2 text-sm text-bolly-600 bg-bolly-50 px-3 py-2 rounded-lg border border-bolly-100 hover:bg-bolly-100 transition-colors break-all"
                                  >
                                    <ExternalLink size={14} className="shrink-0" aria-hidden="true" />
                                    <span>{link.length > 50 ? link.substring(0, 50) + '...' : link}</span>
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        {!isExpanded && (
                          <p className="text-xs text-gray-400 mt-1 truncate">{cleanEmailText(c.email_riassunto)?.substring(0, 80) || ''}</p>
                        )}
                      </div>
                      <ChevronRight size={16} className={`text-gray-300 shrink-0 mt-1 transition-transform ${isExpanded ? 'rotate-90' : ''}`} aria-hidden="true" />
                    </div>
                  </Card>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ============================================================
// APP
// ============================================================

// ============================================================
// SPLIT SPESE
// ============================================================

function FormSplit({ target, profile, onBack, onSave }) {
  // target = { tipo: 'spesa'|'bolletta', id, importo, descrizione }
  const [amici, setAmici] = useState([])
  const [contattiEsterni, setContattiEsterni] = useState([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState([]) // [{ tipo: 'bolly'|'esterno', id, user_id, contatto_esterno_id, nome }]
  const [divisione, setDivisione] = useState('uguale')
  const [importiCustom, setImportiCustom] = useState({}) // { participantKey: importo }
  const [saving, setSaving] = useState(false)
  const [nota, setNota] = useState('')
  const [errore, setErrore] = useState('')

  useEffect(() => {
    Promise.all([getAmici().catch(() => []), getContattiEsterni().catch(() => [])])
      .then(([a, ce]) => { setAmici(a); setContattiEsterni(ce); setLoading(false) })
  }, [])

  const toggleSelect = (p) => {
    const key = p.tipo + '_' + p.id
    if (selected.find(s => s.tipo + '_' + s.id === key)) {
      setSelected(selected.filter(s => s.tipo + '_' + s.id !== key))
      const newImporti = { ...importiCustom }
      delete newImporti[key]
      setImportiCustom(newImporti)
    } else {
      setSelected([...selected, p])
    }
  }

  // Calcolo importi: +1 perché include il creatore
  const numPartecipanti = selected.length + 1
  const importoPerPersona = numPartecipanti > 1 ? Math.round((target.importo / numPartecipanti) * 100) / 100 : 0
  const tuaParte = divisione === 'uguale'
    ? importoPerPersona
    : target.importo - Object.values(importiCustom).reduce((acc, v) => acc + (parseFloat(v) || 0), 0)

  const handleSave = async () => {
    if (selected.length === 0) return
    setSaving(true)
    setErrore('')
    try {
      const partecipanti = selected.map(s => {
        const key = s.tipo + '_' + s.id
        return {
          user_id: s.user_id || null,
          contatto_esterno_id: s.contatto_esterno_id || null,
          nome: s.nome,
          importo: divisione === 'uguale' ? importoPerPersona : (parseFloat(importiCustom[key]) || 0),
        }
      })
      console.log('Split payload:', { tipo: target.tipo, riferimento_id: target.id, importo_totale: target.importo, divisione, partecipanti })
      await createSplit({
        tipo: target.tipo,
        riferimento_id: target.id,
        importo_totale: target.importo,
        divisione,
        nota: nota.trim() || null,
      }, partecipanti)
      if (window.posthog) window.posthog.capture('split_creato', { tipo: target.tipo, divisione, partecipanti: partecipanti.length, fonte: 'form_split' })
      // Push notifications gestite automaticamente dal database trigger
      await onSave()
    } catch (e) {
      console.error('Errore creazione split:', e)
      setErrore(e?.message || 'Errore durante la creazione dello split. Riprova.')
    }
    setSaving(false)
  }

  if (loading) return <Loading />

  const tuttiAmici = [
    ...amici.map(a => ({ tipo: 'bolly', id: a.id, user_id: a.amico_id, contatto_esterno_id: null, nome: a.amico_nome })),
    ...contattiEsterni.map(c => ({ tipo: 'esterno', id: c.id, user_id: null, contatto_esterno_id: c.id, nome: c.nome })),
  ]

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100">
          <ChevronLeft size={22} className="text-gray-500" />
        </button>
        <h1 className="text-xl font-bold text-gray-900">Dividi spesa</h1>
      </div>

      {/* Riepilogo importo */}
      <Card className="p-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 bg-purple-100 rounded-xl flex items-center justify-center">
            <Split size={24} className="text-purple-600" />
          </div>
          <div>
            <p className="font-semibold text-gray-900 text-lg">{formatEuro(target.importo)}</p>
            <p className="text-sm text-gray-500">{target.descrizione}</p>
          </div>
        </div>
      </Card>

      {/* Seleziona amici */}
      <div>
        <p className="text-sm font-semibold text-gray-700 mb-2">Con chi dividi?</p>
        {tuttiAmici.length === 0 ? (
          <Card className="p-4 text-center">
            <p className="text-gray-500 text-sm">Nessun amico aggiunto.</p>
            <p className="text-gray-400 text-xs mt-1">Vai nel Menu → I miei amici per aggiungerne.</p>
          </Card>
        ) : (
          <div className="space-y-2">
            {tuttiAmici.map(a => {
              const key = a.tipo + '_' + a.id
              const isSelected = selected.find(s => s.tipo + '_' + s.id === key)
              return (
                <Card
                  key={key}
                  className={`p-3 cursor-pointer transition-all ${isSelected ? 'border-2 border-bolly-400 bg-bolly-50' : ''}`}
                  onClick={() => toggleSelect(a)}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center ${a.tipo === 'bolly' ? '' : 'bg-gray-200'}`}
                      style={a.tipo === 'bolly' ? { background: 'linear-gradient(145deg, #00897B, #00695C)' } : {}}>
                      <span className={`font-semibold text-lg ${a.tipo === 'bolly' ? 'text-white font-pacifico' : 'text-gray-500'}`}>
                        {a.nome?.[0]?.toUpperCase() || '?'}
                      </span>
                    </div>
                    <div className="flex-1">
                      <p className="font-medium text-gray-900 text-sm">{a.nome}</p>
                      <p className="text-xs text-gray-400">{a.tipo === 'bolly' ? 'Su Bolly' : 'Contatto esterno'}</p>
                    </div>
                    <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center ${isSelected ? 'bg-bolly-500 border-bolly-500' : 'border-gray-300'}`}>
                      {isSelected && <Check size={14} className="text-white" />}
                    </div>
                  </div>
                </Card>
              )
            })}
          </div>
        )}
      </div>

      {/* Tipo divisione */}
      {selected.length > 0 && (
        <>
          <div>
            <p className="text-sm font-semibold text-gray-700 mb-2">Come dividere?</p>
            <div className="flex gap-2">
              <button
                onClick={() => setDivisione('uguale')}
                className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${divisione === 'uguale' ? 'bg-bolly-500 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
              >
                In parti uguali
              </button>
              <button
                onClick={() => setDivisione('personalizzata')}
                className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${divisione === 'personalizzata' ? 'bg-bolly-500 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
              >
                Personalizzata
              </button>
            </div>
          </div>

          {/* Riepilogo divisione */}
          <Card className="p-4 space-y-3">
            <p className="text-sm font-semibold text-gray-700">Riepilogo</p>

            {/* Tu (creatore) */}
            <div className="flex items-center justify-between py-2 border-b border-gray-100">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
                  <span className="text-white font-pacifico text-sm">Tu</span>
                </div>
                <p className="text-sm font-medium text-gray-900">Tu (paghi tutto)</p>
              </div>
              <p className="text-sm font-semibold text-bolly-600">{formatEuro(tuaParte)}</p>
            </div>

            {/* Partecipanti */}
            {selected.map(s => {
              const key = s.tipo + '_' + s.id
              return (
                <div key={key} className="flex items-center justify-between py-2 border-b border-gray-100">
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center ${s.tipo === 'bolly' ? '' : 'bg-gray-200'}`}
                      style={s.tipo === 'bolly' ? { background: 'linear-gradient(145deg, #00897B, #00695C)' } : {}}>
                      <span className={`font-semibold text-sm ${s.tipo === 'bolly' ? 'text-white font-pacifico' : 'text-gray-500'}`}>
                        {s.nome?.[0]?.toUpperCase() || '?'}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-gray-900">{s.nome}</p>
                  </div>
                  {divisione === 'uguale' ? (
                    <p className="text-sm font-semibold text-gray-700">{formatEuro(importoPerPersona)}</p>
                  ) : (
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      value={importiCustom[key] || ''}
                      onChange={e => setImportiCustom({ ...importiCustom, [key]: e.target.value })}
                      placeholder="0,00"
                      className="w-24 text-right text-sm font-semibold border border-gray-200 rounded-lg px-2 py-1.5 focus:outline-none focus:border-bolly-400"
                    />
                  )}
                </div>
              )
            })}

            {divisione === 'personalizzata' && tuaParte < 0 && (
              <p className="text-xs text-red-500">Il totale degli importi supera {formatEuro(target.importo)}</p>
            )}
          </Card>

          {/* Nota opzionale */}
          <input
            type="text"
            value={nota}
            onChange={e => setNota(e.target.value)}
            placeholder="Nota (opzionale)..."
            className="w-full px-4 py-3 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-bolly-400"
          />

          {/* Errore */}
          {errore && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200">
              <p className="text-sm text-red-700">{errore}</p>
            </div>
          )}

          {/* Bottone salva */}
          <button
            onClick={handleSave}
            disabled={saving || selected.length === 0 || (divisione === 'personalizzata' && tuaParte < 0)}
            className="w-full py-3.5 rounded-xl bg-bolly-500 text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {saving ? <Loader2 size={18} className="animate-spin" /> : <Split size={18} />}
            Dividi con {selected.length} {selected.length === 1 ? 'persona' : 'persone'}
          </button>
        </>
      )}
    </div>
  )
}

function DettaglioSplit({ split, onBack, onRefresh }) {
  const [actionLoading, setActionLoading] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  if (!split) return null

  const partecipanti = split.split_partecipanti || []
  const pagati = partecipanti.filter(p => p.pagato).length
  const totaleRecuperato = partecipanti.filter(p => p.pagato).reduce((acc, p) => acc + Number(p.importo), 0)
  const totaleDaRecuperare = partecipanti.reduce((acc, p) => acc + Number(p.importo), 0)

  const handleTogglePagato = async (partecipanteId, pagato) => {
    setActionLoading(partecipanteId)
    try {
      await togglePartecipantePagato(partecipanteId, pagato)
      await onRefresh()
    } catch (e) { console.error('Errore toggle pagato:', e) }
    setActionLoading(null)
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await deleteSplit(split.id)
      await onRefresh()
      onBack()
    } catch (e) { console.error('Errore eliminazione split:', e) }
    setDeleting(false)
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100">
            <ChevronLeft size={22} className="text-gray-500" />
          </button>
          <div className="flex items-center gap-1.5">
            <h1 className="text-xl font-bold text-gray-900">Dettaglio split</h1>
            <TooltipContestuale
              titolo="Dettaglio split"
              descrizione="Una spesa divisa con uno o più amici. Qui vedi chi ha già pagato, chi deve restituire e quanto."
              cose={[
                "Verde = già pagato · Arancione = ancora da saldare",
                "Spunta i partecipanti man mano che ti restituiscono la loro parte",
                "Cestino in alto a destra per eliminare lo split (se hai sbagliato)",
                "Se lo split è collegato a una spesa, l'importo si aggiorna in automatico"
              ]}
            />
          </div>
        </div>
        <button onClick={() => setConfirmDelete(true)} className="p-2 rounded-xl hover:bg-red-50 text-gray-400">
          <Trash2 size={20} />
        </button>
      </div>

      {confirmDelete && (
        <Card className="p-4 border-red-200 bg-red-50">
          <p className="font-medium text-red-800 mb-2">Eliminare questo split?</p>
          <p className="text-sm text-red-600 mb-3">La spesa resterà, ma la divisione verrà rimossa.</p>
          <div className="flex gap-2">
            <button onClick={() => setConfirmDelete(false)} className="flex-1 py-2 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
            <button onClick={handleDelete} disabled={deleting} className="flex-1 py-2 rounded-xl bg-red-600 text-white text-sm font-medium disabled:opacity-50">
              {deleting ? <Loader2 size={16} className="animate-spin mx-auto" /> : 'Elimina'}
            </button>
          </div>
        </Card>
      )}

      {/* Riepilogo */}
      <Card className="p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <p className="text-2xl font-bold text-gray-900">{formatEuro(split.importo_totale)}</p>
            {split.nota && <p className="text-sm text-gray-500 mt-0.5">{split.nota}</p>}
          </div>
          <div className="w-12 h-12 bg-purple-100 rounded-xl flex items-center justify-center">
            <Split size={24} className="text-purple-600" />
          </div>
        </div>
        {/* Barra progresso */}
        <div className="bg-gray-100 rounded-full h-2.5 mb-2">
          <div
            className="bg-green-500 h-2.5 rounded-full transition-all"
            style={{ width: `${totaleDaRecuperare > 0 ? (totaleRecuperato / totaleDaRecuperare) * 100 : 0}%` }}
          />
        </div>
        <p className="text-xs text-gray-500">
          {formatEuro(totaleRecuperato)} di {formatEuro(totaleDaRecuperare)} recuperati · {pagati}/{partecipanti.length} hanno pagato
        </p>
      </Card>

      {/* Lista partecipanti */}
      <div className="space-y-2">
        {partecipanti.map(p => (
          <Card key={p.id} className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`w-11 h-11 rounded-full flex items-center justify-center ${p.user_id ? '' : 'bg-gray-200'}`}
                  style={p.user_id ? { background: 'linear-gradient(145deg, #00897B, #00695C)' } : {}}>
                  <span className={`font-semibold text-lg ${p.user_id ? 'text-white font-pacifico' : 'text-gray-500'}`}>
                    {p.nome?.[0]?.toUpperCase() || '?'}
                  </span>
                </div>
                <div>
                  <p className="font-semibold text-gray-900">{p.nome}</p>
                  <p className="text-sm font-medium text-gray-600">{formatEuro(p.importo)}</p>
                </div>
              </div>
              <button
                onClick={() => handleTogglePagato(p.id, !p.pagato)}
                disabled={actionLoading === p.id}
                className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${p.pagato ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600 hover:bg-amber-100 hover:text-amber-700'}`}
              >
                {actionLoading === p.id ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : p.pagato ? (
                  <span className="flex items-center gap-1"><Check size={14} /> Pagato</span>
                ) : (
                  'Da pagare'
                )}
              </button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}

// ============================================================
// SPLITS RICEVUTI
// ============================================================

function SplitsRicevutiScreen({ splitsRicevuti, onBack, onRefresh, profile }) {
  const [actionLoading, setActionLoading] = useState(null)

  const nonPagati = splitsRicevuti.filter(s => !s.mio_pagato)
  const pagati = splitsRicevuti.filter(s => s.mio_pagato)

  const handleSegnaConfermato = async (partecipanteId, split) => {
    setActionLoading(partecipanteId)
    try {
      await togglePartecipantePagato(partecipanteId, true)
      // Registra la spesa nelle spese giornaliere con categoria "split"
      const oggi = new Date().toISOString().slice(0, 10)
      const desc = split.nota
        ? `Split: ${split.nota} (da ${split.creatore_nome})`
        : `Split da ${split.creatore_nome}`
      await createSpesa({ importo: Number(split.mia_parte), categoria: 'split', descrizione: desc, data: oggi })
      // Push notifications gestite automaticamente dal database trigger
      await onRefresh()
    } catch (e) { console.error('Errore conferma pagamento:', e) }
    setActionLoading(null)
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100">
          <ChevronLeft size={22} className="text-gray-500" />
        </button>
        <h1 className="text-xl font-bold text-gray-900">Split ricevuti</h1>
        <TooltipContestuale
          titolo="Split ricevuti"
          descrizione="Tutte le spese che gli amici hanno diviso con te. Da qui vedi cosa devi ancora pagare e cosa hai già saldato."
          cose={[
            "Sezione Da saldare: ti tocca ancora pagare la tua parte",
            "Sezione Saldati: già regolati",
            "Tocca uno split per vedere il dettaglio (cosa, importo, altri partecipanti)",
            "Quando paghi l'amico, conferma qui la tua parte per chiudere lo split"
          ]}
        />
      </div>

      {nonPagati.length === 0 && pagati.length === 0 && (
        <Card className="p-6 text-center">
          <div className="w-14 h-14 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-3">
            <Split size={28} className="text-gray-400" />
          </div>
          <p className="text-gray-500 text-sm">Nessuno split ricevuto</p>
          <p className="text-gray-400 text-xs mt-1">Quando un amico divide una spesa con te, la vedrai qui.</p>
        </Card>
      )}

      {/* Da saldare */}
      {nonPagati.length > 0 && (
        <div>
          <p className="text-sm font-semibold text-gray-700 mb-2 flex items-center gap-2">
            <CircleDollarSign size={16} className="text-orange-500" />
            Da saldare ({nonPagati.length})
          </p>
          <div className="space-y-2.5">
            {nonPagati.map(s => (
              <Card key={s.id} className="p-4 border-orange-100">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <div className="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
                      <span className="text-white font-pacifico text-sm">{s.creatore_nome?.[0]?.toUpperCase() || '?'}</span>
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 truncate">{s.creatore_nome} ha diviso con te</p>
                      <p className="text-xs text-gray-500">{s.nota || (s.tipo === 'spesa' ? 'Spesa' : 'Bolletta')} · {s.divisione === 'uguale' ? 'Parti uguali' : 'Personalizzata'}</p>
                      <p className="text-xs text-gray-400 mt-0.5">{formatData(s.created_at)}</p>
                    </div>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="text-lg font-bold text-orange-600">{formatEuro(s.mia_parte)}</p>
                    <button
                      onClick={() => handleSegnaConfermato(s.mio_partecipante_id, s)}
                      disabled={actionLoading === s.mio_partecipante_id}
                      className="mt-1 px-3 py-1.5 rounded-lg bg-bolly-500 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      {actionLoading === s.mio_partecipante_id ? <Loader2 size={12} className="animate-spin" /> : 'Ho pagato'}
                    </button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Già saldati */}
      {pagati.length > 0 && (
        <div>
          <p className="text-sm font-semibold text-gray-700 mb-2 flex items-center gap-2">
            <Check size={16} className="text-green-500" />
            Già saldati ({pagati.length})
          </p>
          <div className="space-y-2">
            {pagati.map(s => (
              <Card key={s.id} className="p-3 opacity-70">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-green-100 flex items-center justify-center">
                      <Check size={16} className="text-green-600" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-gray-700">{s.creatore_nome}</p>
                      <p className="text-xs text-gray-400">{s.nota || (s.tipo === 'spesa' ? 'Spesa' : 'Bolletta')}</p>
                    </div>
                  </div>
                  <p className="text-sm font-semibold text-green-600 line-through">{formatEuro(s.mia_parte)}</p>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ============================================================
// AMICI
// ============================================================

function SchermataAmici({ onBack, session, profile, splits = [], splitsRicevuti = [] }) {
  const [amici, setAmici] = useState([])
  const [richiesteRicevute, setRichiesteRicevute] = useState([])
  const [richiesteInviate, setRichiesteInviate] = useState([])
  const [contattiEsterni, setContattiEsterni] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAggiungi, setShowAggiungi] = useState(false)
  const [searchEmail, setSearchEmail] = useState('')
  const [searchResult, setSearchResult] = useState(null) // null = non cercato, 'not_found', 'already_friend', 'already_sent', oggetto utente
  const [searching, setSearching] = useState(false)
  const [nomeEsterno, setNomeEsterno] = useState('')
  const [emailEsterno, setEmailEsterno] = useState('')
  const [saving, setSaving] = useState(false)
  const [actionLoading, setActionLoading] = useState(null) // id dell'amicizia/contatto in azione
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [tab, setTab] = useState('amici') // 'amici' | 'richieste' | 'saldi'

  const loadAmici = async () => {
    try {
      const [a, rr, ri, ce] = await Promise.all([
        getAmici(), getRichiesteRicevute(), getRichiesteInviate(), getContattiEsterni()
      ])
      setAmici(a)
      setRichiesteRicevute(rr)
      setRichiesteInviate(ri)
      setContattiEsterni(ce)
    } catch (e) { console.error('Errore caricamento amici:', e) }
    setLoading(false)
  }

  useEffect(() => { loadAmici() }, [])

  const handleCercaUtente = async () => {
    const email = searchEmail.trim().toLowerCase()
    if (!email) return
    setSearching(true)
    setSearchResult(null)
    try {
      // Controlla se è la propria email
      if (email === session?.user?.email?.toLowerCase()) {
        setSearchResult('self')
        setSearching(false)
        return
      }
      const utente = await cercaUtenteBolly(email)
      if (!utente) {
        setSearchResult('not_found')
      } else {
        // Controlla se già amici o richiesta già inviata
        const giàAmico = amici.find(a => a.amico_id === utente.user_id)
        if (giàAmico) {
          setSearchResult('already_friend')
        } else {
          const giàInviata = richiesteInviate.find(r => r.destinatario_id === utente.user_id)
          if (giàInviata) {
            setSearchResult('already_sent')
          } else {
            setSearchResult(utente)
          }
        }
      }
    } catch (e) { console.error('Errore ricerca:', e); setSearchResult('not_found') }
    setSearching(false)
  }

  const handleInviaRichiesta = async (userId) => {
    setSaving(true)
    try {
      await inviaRichiestaAmicizia(userId)
      // Push notifications gestite automaticamente dal database trigger
      setSearchEmail('')
      setSearchResult(null)
      setShowAggiungi(false)
      await loadAmici()
    } catch (e) { console.error('Errore invio richiesta:', e) }
    setSaving(false)
  }

  const handleAggiungiEsterno = async (emailOverride) => {
    const nome = nomeEsterno.trim()
    const email = (emailOverride || emailEsterno || searchEmail).trim().toLowerCase()
    if (!nome || !email) return
    setSaving(true)
    try {
      await addContattoEsterno({ nome, email })
      setNomeEsterno('')
      setEmailEsterno('')
      setShowAggiungi(false)
      await loadAmici()
    } catch (e) { console.error('Errore aggiunta contatto:', e) }
    setSaving(false)
  }

  const handleAccetta = async (id) => {
    setActionLoading(id)
    try {
      await accettaAmicizia(id)
      await loadAmici()
    } catch (e) { console.error('Errore accettazione:', e) }
    setActionLoading(null)
  }

  const handleRifiuta = async (id) => {
    setActionLoading(id)
    try {
      await rifiutaAmicizia(id)
      await loadAmici()
    } catch (e) { console.error('Errore rifiuto:', e) }
    setActionLoading(null)
  }

  const handleRimuoviAmico = async (amiciziaId) => {
    setActionLoading(amiciziaId)
    try {
      await rimuoviAmico(amiciziaId)
      setConfirmDelete(null)
      await loadAmici()
    } catch (e) { console.error('Errore rimozione:', e) }
    setActionLoading(null)
  }

  const handleRimuoviEsterno = async (id) => {
    setActionLoading(id)
    try {
      await deleteContattoEsterno(id)
      setConfirmDelete(null)
      await loadAmici()
    } catch (e) { console.error('Errore rimozione contatto:', e) }
    setActionLoading(null)
  }

  const totaleRichieste = richiesteRicevute.length

  if (loading) return <Loading />

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100">
            <ChevronLeft size={22} className="text-gray-500" />
          </button>
          <div className="flex items-center gap-1.5">
            <h1 className="text-xl font-bold text-gray-900">I miei amici</h1>
            <TooltipContestuale
              titolo="Amici"
              descrizione="La tua rubrica Bolly: ti serve per dividere le spese con qualcuno. Puoi aggiungere amici già su Bolly o invitare chi non c'è ancora."
              cose={[
                "Cerca un amico per email o invitalo se non è su Bolly",
                "Le richieste in attesa di accettazione stanno in alto",
                "Tocca un amico per vedere i vostri split aperti e saldi netti",
                "Da qui parti per creare un nuovo split (dividi spesa)"
              ]}
            />
          </div>
        </div>
        <button
          onClick={() => { setShowAggiungi(true); setSearchEmail(''); setSearchResult(null); setNomeEsterno(''); setEmailEsterno('') }}
          className="p-2.5 rounded-xl bg-bolly-500 text-white shadow-sm"
        >
          <UserPlus size={20} />
        </button>
      </div>

      {/* Tab: Amici / Richieste / Saldi */}
      <div className="flex gap-2">
        <button
          onClick={() => setTab('amici')}
          className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${tab === 'amici' ? 'bg-bolly-500 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
        >
          Amici ({amici.length + contattiEsterni.length})
        </button>
        <button
          onClick={() => setTab('richieste')}
          className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors relative ${tab === 'richieste' ? 'bg-bolly-500 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
        >
          Richieste
          {totaleRichieste > 0 && (
            <span className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">{totaleRichieste}</span>
          )}
        </button>
        <button
          onClick={() => setTab('saldi')}
          className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${tab === 'saldi' ? 'bg-bolly-500 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
        >
          Saldi
        </button>
      </div>

      {/* Modale Aggiungi Amico */}
      {showAggiungi && (
        <Card className="p-4 border-2 border-bolly-200">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-gray-900">Aggiungi amico</h3>
            <button onClick={() => setShowAggiungi(false)} className="p-1 rounded-lg hover:bg-gray-100">
              <X size={18} className="text-gray-400" />
            </button>
          </div>

          {/* Cerca utente Bolly per email */}
          <div className="space-y-3">
            <p className="text-xs text-gray-500">Cerca per email per trovare chi è già su Bolly</p>
            <div className="flex gap-2">
              <input
                type="email"
                value={searchEmail}
                onChange={e => { setSearchEmail(e.target.value); setSearchResult(null) }}
                onKeyDown={e => { if (e.key === 'Enter') handleCercaUtente() }}
                placeholder="Email dell'amico..."
                className="flex-1 px-3 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-bolly-400"
              />
              <button
                onClick={handleCercaUtente}
                disabled={searching || !searchEmail.trim()}
                className="px-4 py-2.5 rounded-xl bg-bolly-500 text-white text-sm font-medium disabled:opacity-50"
              >
                {searching ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
              </button>
            </div>

            {/* Risultato ricerca */}
            {searchResult === 'self' && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                <p className="text-sm text-amber-700">Non puoi aggiungere te stesso!</p>
              </div>
            )}
            {searchResult === 'already_friend' && (
              <div className="bg-green-50 border border-green-200 rounded-xl p-3">
                <p className="text-sm text-green-700">Siete già amici!</p>
              </div>
            )}
            {searchResult === 'already_sent' && (
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-3">
                <p className="text-sm text-blue-700">Richiesta già inviata, in attesa di risposta.</p>
              </div>
            )}
            {searchResult && typeof searchResult === 'object' && searchResult.user_id && (
              <div className="bg-green-50 border border-green-200 rounded-xl p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full flex items-center justify-center" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
                      <span className="text-white font-pacifico text-lg">{searchResult.nome?.[0]?.toUpperCase() || 'U'}</span>
                    </div>
                    <div>
                      <p className="font-semibold text-gray-900 text-sm">{searchResult.nome}</p>
                      <p className="text-xs text-gray-500">Su Bolly</p>
                    </div>
                  </div>
                  <button
                    onClick={() => handleInviaRichiesta(searchResult.user_id)}
                    disabled={saving}
                    className="px-4 py-2 rounded-xl bg-bolly-500 text-white text-sm font-medium disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                    Invita
                  </button>
                </div>
              </div>
            )}

            {/* Se non trovato: form contatto esterno */}
            {searchResult === 'not_found' && (
              <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-3">
                <p className="text-sm text-gray-600">Nessun utente Bolly con questa email. Aggiungilo come contatto esterno:</p>
                <input
                  type="text"
                  value={nomeEsterno}
                  onChange={e => setNomeEsterno(e.target.value)}
                  placeholder="Nome dell'amico"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-bolly-400"
                />
                <div className="bg-white px-3 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-600">
                  {searchEmail}
                </div>
                <button
                  onClick={() => handleAggiungiEsterno(searchEmail)}
                  disabled={saving || !nomeEsterno.trim()}
                  className="w-full py-2.5 rounded-xl bg-bolly-500 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                  Aggiungi contatto
                </button>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* TAB: Lista amici */}
      {tab === 'amici' && (
        <div className="space-y-3">
          {amici.length === 0 && contattiEsterni.length === 0 ? (
            <Card className="p-8 text-center">
              <Users size={40} className="text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500 text-sm">Nessun amico ancora.</p>
              <p className="text-gray-400 text-xs mt-1">Tocca + per aggiungere il primo!</p>
            </Card>
          ) : (
            <>
              {/* Amici Bolly */}
              {amici.map(a => (
                <Card key={a.id} className="p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-full flex items-center justify-center" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
                        <span className="text-white font-pacifico text-lg">{a.amico_nome?.[0]?.toUpperCase() || 'U'}</span>
                      </div>
                      <div>
                        <p className="font-semibold text-gray-900">{a.amico_nome}</p>
                        <div className="flex items-center gap-1 mt-0.5">
                          <span className="w-2 h-2 rounded-full bg-bolly-500" />
                          <span className="text-xs text-bolly-600">Su Bolly</span>
                        </div>
                      </div>
                    </div>
                    {confirmDelete === a.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleRimuoviAmico(a.id)}
                          disabled={actionLoading === a.id}
                          className="px-3 py-1.5 rounded-lg bg-red-500 text-white text-xs font-medium disabled:opacity-50"
                        >
                          {actionLoading === a.id ? <Loader2 size={12} className="animate-spin" /> : 'Conferma'}
                        </button>
                        <button onClick={() => setConfirmDelete(null)} className="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-600 text-xs font-medium">
                          Annulla
                        </button>
                      </div>
                    ) : (
                      <button onClick={() => setConfirmDelete(a.id)} className="p-2 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500">
                        <UserX size={18} />
                      </button>
                    )}
                  </div>
                </Card>
              ))}

              {/* Contatti esterni */}
              {contattiEsterni.map(c => (
                <Card key={c.id} className="p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-full bg-gray-200 flex items-center justify-center">
                        <span className="text-gray-500 font-semibold text-lg">{c.nome?.[0]?.toUpperCase() || '?'}</span>
                      </div>
                      <div>
                        <p className="font-semibold text-gray-900">{c.nome}</p>
                        <div className="flex items-center gap-1 mt-0.5">
                          <span className="w-2 h-2 rounded-full bg-gray-400" />
                          <span className="text-xs text-gray-500">{c.email || c.telefono}</span>
                        </div>
                      </div>
                    </div>
                    {confirmDelete === c.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleRimuoviEsterno(c.id)}
                          disabled={actionLoading === c.id}
                          className="px-3 py-1.5 rounded-lg bg-red-500 text-white text-xs font-medium disabled:opacity-50"
                        >
                          {actionLoading === c.id ? <Loader2 size={12} className="animate-spin" /> : 'Conferma'}
                        </button>
                        <button onClick={() => setConfirmDelete(null)} className="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-600 text-xs font-medium">
                          Annulla
                        </button>
                      </div>
                    ) : (
                      <button onClick={() => setConfirmDelete(c.id)} className="p-2 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500">
                        <UserX size={18} />
                      </button>
                    )}
                  </div>
                </Card>
              ))}
            </>
          )}
        </div>
      )}

      {/* TAB: Richieste */}
      {tab === 'richieste' && (
        <div className="space-y-3">
          {/* Richieste ricevute */}
          {richiesteRicevute.length > 0 && (
            <>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider px-1">Ricevute</p>
              {richiesteRicevute.map(r => (
                <Card key={r.id} className="p-4 border-l-4 border-l-bolly-400">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-full flex items-center justify-center" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
                        <span className="text-white font-pacifico text-lg">{r.richiedente_nome?.[0]?.toUpperCase() || 'U'}</span>
                      </div>
                      <div>
                        <p className="font-semibold text-gray-900">{r.richiedente_nome}</p>
                        <p className="text-xs text-gray-500">Vuole aggiungerti come amico</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleAccetta(r.id)}
                        disabled={actionLoading === r.id}
                        className="p-2 rounded-lg bg-green-100 text-green-600 hover:bg-green-200 disabled:opacity-50"
                      >
                        {actionLoading === r.id ? <Loader2 size={18} className="animate-spin" /> : <UserCheck size={18} />}
                      </button>
                      <button
                        onClick={() => handleRifiuta(r.id)}
                        disabled={actionLoading === r.id}
                        className="p-2 rounded-lg bg-red-100 text-red-500 hover:bg-red-200 disabled:opacity-50"
                      >
                        <X size={18} />
                      </button>
                    </div>
                  </div>
                </Card>
              ))}
            </>
          )}

          {/* Richieste inviate */}
          {richiesteInviate.length > 0 && (
            <>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider px-1 mt-4">Inviate</p>
              {richiesteInviate.map(r => (
                <Card key={r.id} className="p-4 opacity-75">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-full flex items-center justify-center bg-gray-200">
                      <Clock size={20} className="text-gray-400" />
                    </div>
                    <div>
                      <p className="font-semibold text-gray-900">{r.destinatario_nome}</p>
                      <p className="text-xs text-gray-500">In attesa di risposta...</p>
                    </div>
                  </div>
                </Card>
              ))}
            </>
          )}

          {richiesteRicevute.length === 0 && richiesteInviate.length === 0 && (
            <Card className="p-8 text-center">
              <Mail size={40} className="text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500 text-sm">Nessuna richiesta.</p>
            </Card>
          )}
        </div>
      )}

      {/* TAB: Saldi netti */}
      {tab === 'saldi' && (() => {
        // Calcola saldi netti tra amici
        const userId = session?.user?.id
        const saldiMap = {} // { amicoId: { nome, saldo } } — positivo = ti devono, negativo = devi tu

        // Split creati da me → partecipanti non pagati mi devono
        splits.forEach(s => {
          (s.split_partecipanti || []).forEach(p => {
            if (!p.user_id || p.user_id === userId) return
            if (!saldiMap[p.user_id]) saldiMap[p.user_id] = { nome: p.nome, saldo: 0 }
            if (!p.pagato) saldiMap[p.user_id].saldo += Number(p.importo)
          })
        })

        // Split ricevuti da me → se non pagato, devo al creatore
        splitsRicevuti.forEach(s => {
          if (!s.user_id || s.user_id === userId) return
          if (!saldiMap[s.user_id]) saldiMap[s.user_id] = { nome: s.creatore_nome || 'Utente', saldo: 0 }
          if (!s.mio_pagato) saldiMap[s.user_id].saldo -= Number(s.mia_parte)
        })

        const saldiArray = Object.entries(saldiMap)
          .map(([id, v]) => ({ id, nome: v.nome, saldo: Math.round(v.saldo * 100) / 100 }))
          .filter(s => s.saldo !== 0)
          .sort((a, b) => b.saldo - a.saldo) // prima chi ti deve di più

        const totaleCredito = saldiArray.filter(s => s.saldo > 0).reduce((a, s) => a + s.saldo, 0)
        const totaleDebito = saldiArray.filter(s => s.saldo < 0).reduce((a, s) => a + Math.abs(s.saldo), 0)

        return (
          <div className="space-y-4">
            {/* Riepilogo totale */}
            <div className="grid grid-cols-2 gap-3">
              <Card className="p-4 bg-green-50 border-green-200">
                <div className="flex items-center gap-2 mb-1">
                  <ArrowDownRight size={16} className="text-green-600" />
                  <p className="text-xs font-semibold text-green-700">Ti devono</p>
                </div>
                <p className="text-xl font-bold text-green-700">{formatEuro(totaleCredito)}</p>
              </Card>
              <Card className="p-4 bg-orange-50 border-orange-200">
                <div className="flex items-center gap-2 mb-1">
                  <ArrowUpRight size={16} className="text-orange-600" />
                  <p className="text-xs font-semibold text-orange-700">Devi</p>
                </div>
                <p className="text-xl font-bold text-orange-700">{formatEuro(totaleDebito)}</p>
              </Card>
            </div>

            {saldiArray.length === 0 ? (
              <Card className="p-8 text-center">
                <Scale size={40} className="text-gray-300 mx-auto mb-3" />
                <p className="text-gray-500 text-sm">Tutti i conti sono in pari!</p>
                <p className="text-gray-400 text-xs mt-1">I saldi si aggiornano in base agli split aperti.</p>
              </Card>
            ) : (
              <div className="space-y-2.5">
                {saldiArray.map(s => (
                  <Card key={s.id} className="p-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-full flex items-center justify-center" style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}>
                          <span className="text-white font-pacifico text-lg">{s.nome?.[0]?.toUpperCase() || '?'}</span>
                        </div>
                        <div>
                          <p className="font-semibold text-gray-900">{s.nome}</p>
                          <p className="text-xs text-gray-500">
                            {s.saldo > 0 ? 'Ti deve' : 'Gli devi'}
                          </p>
                        </div>
                      </div>
                      <div className={`text-right`}>
                        <p className={`text-lg font-bold ${s.saldo > 0 ? 'text-green-600' : 'text-orange-600'}`}>
                          {s.saldo > 0 ? '+' : '-'}{formatEuro(Math.abs(s.saldo))}
                        </p>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )
      })()}
    </div>
  )
}

// ============================================================
// PROFILO
// ============================================================

// ============================================================
// SALVADANAI
// ============================================================

const ICONE_SALVADANAIO = ['🐷', '🏖️', '🚗', '🏠', '🎓', '💻', '✈️', '🎁', '💍', '🏥', '🎯', '💰']

function FormSalvadanaio({ onSave, onBack, editData }) {
  const [nome, setNome] = useState(editData?.nome || '')
  const [obiettivo, setObiettivo] = useState(editData?.obiettivo || '')
  const [dataTarget, setDataTarget] = useState(editData?.data_target || '')
  const [icona, setIcona] = useState(editData?.icona || '🐷')
  const [ricorrente, setRicorrente] = useState(editData?.versamento_ricorrente ? true : false)
  const [importoRicorrente, setImportoRicorrente] = useState(editData?.versamento_ricorrente || '')
  const [frequenza, setFrequenza] = useState(editData?.frequenza_versamento || 'mensile')
  const [saving, setSaving] = useState(false)

  const handleSubmit = async () => {
    if (!nome.trim() || !obiettivo) return
    setSaving(true)
    try {
      const data = {
        nome: nome.trim(),
        obiettivo: Number(obiettivo),
        data_target: dataTarget || null,
        icona
      }
      if (ricorrente && importoRicorrente && Number(importoRicorrente) > 0) {
        data.versamento_ricorrente = Number(importoRicorrente)
        data.frequenza_versamento = frequenza
        // Se è un nuovo salvadanaio o non ha ancora prossimo_versamento, calcola la prima data
        if (!editData?.prossimo_versamento) {
          const oggi = new Date()
          if (frequenza === 'settimanale') oggi.setDate(oggi.getDate() + 7)
          else if (frequenza === 'bisettimanale') oggi.setDate(oggi.getDate() + 14)
          else oggi.setMonth(oggi.getMonth() + 1)
          data.prossimo_versamento = oggi.toISOString().slice(0, 10)
        }
      } else {
        data.versamento_ricorrente = null
        data.frequenza_versamento = null
        data.prossimo_versamento = null
      }
      await onSave(data)
    } catch (e) { console.error('Errore salvataggio salvadanaio:', e) }
    setSaving(false)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-500" /></button>
        <h1 className="text-xl font-bold text-gray-900">{editData ? 'Modifica salvadanaio' : 'Nuovo salvadanaio'}</h1>
      </div>

      <Card className="p-4 space-y-4">
        {/* Icona */}
        <div>
          <label className="text-sm font-medium text-gray-700 mb-2 block">Scegli un'icona</label>
          <div className="flex flex-wrap gap-2">
            {ICONE_SALVADANAIO.map(e => (
              <button key={e} onClick={() => setIcona(e)} className={`w-11 h-11 rounded-xl text-xl flex items-center justify-center transition-all ${icona === e ? 'bg-amber-100 ring-2 ring-amber-400 scale-110' : 'bg-gray-50 hover:bg-gray-100'}`}>{e}</button>
            ))}
          </div>
        </div>

        {/* Nome */}
        <div>
          <label className="text-sm font-medium text-gray-700 mb-1 block">Nome del fondo</label>
          <input type="text" value={nome} onChange={e => setNome(e.target.value)} placeholder="Es. Ferie estive, Auto nuova..." className="w-full p-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-300 focus:border-bolly-500 outline-none" />
        </div>

        {/* Obiettivo */}
        <div>
          <label className="text-sm font-medium text-gray-700 mb-1 block">Obiettivo (€)</label>
          <input type="number" inputMode="decimal" value={obiettivo} onChange={e => setObiettivo(e.target.value)} placeholder="0,00" className="w-full p-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-300 focus:border-bolly-500 outline-none" />
        </div>

        {/* Data target */}
        <div>
          <label className="text-sm font-medium text-gray-700 mb-1 block">Data obiettivo <span className="text-gray-400 font-normal">(opzionale)</span></label>
          <input type="date" value={dataTarget} onChange={e => setDataTarget(e.target.value)} className="w-full p-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-300 focus:border-bolly-500 outline-none" style={{ maxWidth: '100%', boxSizing: 'border-box', WebkitAppearance: 'none' }} />
        </div>

        {/* Versamento ricorrente */}
        <div className="border-t border-gray-100 pt-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <label className="text-sm font-medium text-gray-700">Versamento automatico</label>
              <p className="text-xs text-gray-400">Versa una cifra fissa in automatico</p>
            </div>
            <button onClick={() => setRicorrente(!ricorrente)} className={`relative w-11 h-6 rounded-full transition-colors ${ricorrente ? 'bg-bolly-500' : 'bg-gray-200'}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${ricorrente ? 'translate-x-5' : ''}`} />
            </button>
          </div>
          {ricorrente && (
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-gray-500 mb-1 block">Importo (€)</label>
                <input type="number" inputMode="decimal" value={importoRicorrente} onChange={e => setImportoRicorrente(e.target.value)} placeholder="0,00" className="w-full p-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-300 focus:border-bolly-500 outline-none" />
              </div>
              <div>
                <label className="text-xs font-medium text-gray-500 mb-1 block">Frequenza</label>
                <div className="grid grid-cols-3 gap-2">
                  {[{ value: 'settimanale', label: 'Settimana' }, { value: 'bisettimanale', label: '2 settimane' }, { value: 'mensile', label: 'Mese' }].map(f => (
                    <button key={f.value} onClick={() => setFrequenza(f.value)} className={`py-2.5 px-2 rounded-xl text-xs font-medium border transition-colors ${frequenza === f.value ? 'bg-bolly-500 border-bolly-500 text-white' : 'border-gray-200 text-gray-600 bg-white'}`}>{f.label}</button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>

      <button onClick={handleSubmit} disabled={!nome.trim() || !obiettivo || saving} className="w-full py-3.5 bg-bolly-500 text-white rounded-xl font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
        {saving ? <Loader2 size={20} className="animate-spin" /> : <PiggyBank size={20} />}
        {editData ? 'Salva modifiche' : 'Crea salvadanaio'}
      </button>
    </div>
  )
}

function SchermataSalvadanai({ salvadanai, versamenti, onBack, onNavigate, onRefresh }) {
  const [deletingId, setDeletingId] = useState(null)

  const getTotaleVersamenti = (salvadanaiId) => {
    return (versamenti || []).filter(v => v.salvadanaio_id === salvadanaiId).reduce((sum, v) => sum + Number(v.importo), 0)
  }

  const handleDelete = async (id) => {
    try {
      await deleteSalvadanaio(id)
      setDeletingId(null)
      if (onRefresh) await onRefresh()
    } catch (e) { console.error('Errore eliminazione salvadanaio:', e) }
  }

  const attivi = (salvadanai || []).filter(s => !s.archiviato)
  const archiviati = (salvadanai || []).filter(s => s.archiviato)

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-500" /></button>
          <div className="flex items-center gap-1.5">
            <h1 className="text-xl font-bold text-gray-900">I miei salvadanai</h1>
            <TooltipContestuale
              titolo="Salvadanai"
              descrizione="Metti soldi da parte per i tuoi obiettivi: vacanza, regalo, fondo di emergenza. Bolly tiene il conto."
              cose={[
                "Crea un salvadanaio con nome, icona e importo obiettivo",
                "Aggiungi versamenti a mano o programmali ricorrenti (mensili, settimanali)",
                "Quando raggiungi l'obiettivo, ricevi una notifica festeggiamento",
                "Archivia un salvadanaio quando l'hai usato senza eliminarlo"
              ]}
            />
          </div>
        </div>
        <button onClick={() => onNavigate('aggiungi-salvadanaio')} className="p-2 rounded-xl bg-bolly-50 text-bolly-600 hover:bg-bolly-100"><Plus size={20} /></button>
      </div>

      {attivi.length === 0 && archiviati.length === 0 && (
        <div className="text-center py-12">
          <PiggyBank size={48} className="text-gray-200 mx-auto mb-3" />
          <p className="text-gray-400 font-medium">Nessun salvadanaio ancora</p>
          <p className="text-sm text-gray-300 mt-1">Crea il tuo primo fondo risparmio!</p>
          <button onClick={() => onNavigate('aggiungi-salvadanaio')} className="mt-4 px-5 py-2.5 bg-bolly-500 text-white rounded-xl font-medium text-sm">Crea salvadanaio</button>
        </div>
      )}

      {attivi.map(s => {
        const totale = getTotaleVersamenti(s.id)
        const percentuale = Math.min(100, Math.round((totale / Number(s.obiettivo)) * 100))
        const completato = totale >= Number(s.obiettivo)
        return (
          <Card key={s.id} className={`p-4 active:scale-[0.98] transition-transform ${completato ? 'bg-green-50 border-green-200' : ''}`} onClick={() => onNavigate('dettaglio-salvadanaio', s.id)}>
            <div className="flex items-center gap-3">
              <div className={`w-12 h-12 rounded-xl flex items-center justify-center text-xl ${completato ? 'bg-green-100' : 'bg-amber-50'}`}>{s.icona}</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-gray-900 truncate">{s.nome}</p>
                  {completato && <Check size={16} className="text-green-600 flex-shrink-0" />}
                </div>
                <div className="flex items-center gap-2 mt-1.5">
                  <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                    <div className={`h-full rounded-full transition-all ${completato ? 'bg-green-500' : 'bg-amber-500'}`} style={{ width: `${percentuale}%` }} />
                  </div>
                  <span className="text-xs font-medium text-gray-500 flex-shrink-0">{percentuale}%</span>
                </div>
                <div className="flex items-center justify-between mt-1">
                  <p className="text-xs text-gray-500">{formatEuro(totale)} / {formatEuro(s.obiettivo)}</p>
                  {s.data_target && <p className="text-xs text-gray-400">Entro il {formatData(s.data_target)}</p>}
                </div>
              </div>
              <ChevronRight size={18} className="text-gray-400 flex-shrink-0" />
            </div>
          </Card>
        )
      })}

      {archiviati.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wide mb-2">Archiviati</h2>
          {archiviati.map(s => {
            const totale = getTotaleVersamenti(s.id)
            return (
              <Card key={s.id} className="p-4 opacity-60 mb-2" onClick={() => onNavigate('dettaglio-salvadanaio', s.id)}>
                <div className="flex items-center gap-3">
                  <span className="text-xl">{s.icona}</span>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-600 truncate">{s.nome}</p>
                    <p className="text-xs text-gray-400">{formatEuro(totale)} raccolti · Completato</p>
                  </div>
                  <button onClick={(e) => { e.stopPropagation(); setDeletingId(s.id) }} className="p-1.5 rounded-lg hover:bg-red-50 text-gray-300 hover:text-red-500">
                    <X size={18} />
                  </button>
                </div>
              </Card>
            )
          })}
        </div>
      )}

      {/* Conferma eliminazione */}
      {deletingId && (
        <div className="!m-0 fixed inset-0 bg-black/40 flex items-center justify-center z-50 px-6">
          <Card className="p-6 w-full max-w-sm">
            <p className="font-semibold text-gray-900 mb-2">Eliminare questo salvadanaio?</p>
            <p className="text-sm text-gray-500 mb-4">Verranno eliminati anche tutti i versamenti associati.</p>
            <div className="flex gap-3">
              <button onClick={() => setDeletingId(null)} className="flex-1 py-2.5 border border-gray-200 rounded-xl font-medium text-gray-700">Annulla</button>
              <button onClick={() => handleDelete(deletingId)} className="flex-1 py-2.5 bg-red-500 text-white rounded-xl font-medium">Elimina</button>
            </div>
          </Card>
        </div>
      )}
    </div>
  )
}

function DettaglioSalvadanaio({ salvadanaio, versamenti, onBack, onRefresh, onNavigateEdit }) {
  const [importo, setImporto] = useState('')
  const [nota, setNota] = useState('')
  const [saving, setSaving] = useState(false)
  const [deletingVersamento, setDeletingVersamento] = useState(null)
  const [showArchiviaConfirm, setShowArchiviaConfirm] = useState(false)

  const versamentiSalvadanaio = (versamenti || []).filter(v => v.salvadanaio_id === salvadanaio.id)
  const totale = versamentiSalvadanaio.reduce((sum, v) => sum + Number(v.importo), 0)
  const percentuale = Math.min(100, Math.round((totale / Number(salvadanaio.obiettivo)) * 100))
  const completato = totale >= Number(salvadanaio.obiettivo)
  const mancante = Math.max(0, Number(salvadanaio.obiettivo) - totale)

  // Calcola media mensile e stima mesi rimanenti
  const giorniMesi = (() => {
    if (versamentiSalvadanaio.length === 0) return null
    const primo = new Date(versamentiSalvadanaio[versamentiSalvadanaio.length - 1].data)
    const oggi = new Date()
    const diffMesi = Math.max(1, (oggi.getFullYear() - primo.getFullYear()) * 12 + oggi.getMonth() - primo.getMonth())
    const mediaMensile = totale / diffMesi
    const mesiRimanenti = mediaMensile > 0 ? Math.ceil(mancante / mediaMensile) : null
    return { mediaMensile, mesiRimanenti }
  })()

  const handleVersamento = async () => {
    if (!importo || Number(importo) <= 0) return
    setSaving(true)
    try {
      await createVersamento({ salvadanaio_id: salvadanaio.id, importo: Number(importo), nota: nota.trim() || null, data: new Date().toISOString().slice(0, 10) })
      setImporto('')
      setNota('')
      if (onRefresh) await onRefresh()
    } catch (e) { console.error('Errore versamento:', e) }
    setSaving(false)
  }

  const handleDeleteVersamento = async (id) => {
    try {
      await deleteVersamento(id)
      setDeletingVersamento(null)
      if (onRefresh) await onRefresh()
    } catch (e) { console.error('Errore eliminazione versamento:', e) }
  }

  const handleArchivia = async () => {
    try {
      await updateSalvadanaio(salvadanaio.id, { archiviato: !salvadanaio.archiviato })
      setShowArchiviaConfirm(false)
      if (onRefresh) await onRefresh()
    } catch (e) { console.error('Errore archiviazione:', e) }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100"><ChevronLeft size={22} className="text-gray-500" /></button>
          <span className="text-2xl">{salvadanaio.icona}</span>
          <div className="flex items-center gap-1.5 min-w-0">
            <h1 className="text-xl font-bold text-gray-900 truncate">{salvadanaio.nome}</h1>
            <TooltipContestuale
              titolo="Dettaglio salvadanaio"
              descrizione="L'andamento di questo salvadanaio: quanto hai messo da parte, quanto manca all'obiettivo e tutti i versamenti fatti."
              cose={[
                "Tocca + per aggiungere un nuovo versamento",
                "La matita in alto a destra apre la modifica (nome, obiettivo, icona)",
                "Se hai impostato versamenti ricorrenti, vedi anche le prossime date",
                "Quando completi l'obiettivo puoi archiviare il salvadanaio"
              ]}
            />
          </div>
        </div>
        <button onClick={onNavigateEdit} className="p-2 rounded-xl hover:bg-gray-100"><Pencil size={18} className="text-gray-400" /></button>
      </div>

      {/* Progresso principale */}
      <Card className={`p-5 ${completato ? 'bg-green-50 border-green-200' : ''}`}>
        <div className="text-center mb-4">
          <p className={`text-3xl font-bold ${completato ? 'text-green-600' : 'text-gray-900'}`}>{formatEuro(totale)}</p>
          <p className="text-sm text-gray-500 mt-1">su {formatEuro(salvadanaio.obiettivo)}</p>
        </div>
        <div className="h-3 bg-gray-100 rounded-full overflow-hidden mb-2">
          <div className={`h-full rounded-full transition-all ${completato ? 'bg-green-500' : 'bg-amber-500'}`} style={{ width: `${percentuale}%` }} />
        </div>
        <div className="flex items-center justify-between text-xs text-gray-500">
          <span>{percentuale}% raggiunto</span>
          {!completato && <span>Mancano {formatEuro(mancante)}</span>}
          {completato && <span className="text-green-600 font-semibold">Obiettivo raggiunto! 🎉</span>}
        </div>
        {salvadanaio.data_target && (
          <p className="text-xs text-gray-400 text-center mt-2">Obiettivo entro il {formatData(salvadanaio.data_target)}</p>
        )}
        {!completato && giorniMesi?.mesiRimanenti && (
          <p className="text-xs text-bolly-600 text-center mt-1">
            Media {formatEuro(giorniMesi.mediaMensile)}/mese · ~{giorniMesi.mesiRimanenti} {giorniMesi.mesiRimanenti === 1 ? 'mese' : 'mesi'} al traguardo
          </p>
        )}
        {salvadanaio.versamento_ricorrente && !salvadanaio.archiviato && (
          <div className="flex items-center justify-center gap-2 mt-2 py-1.5 px-3 bg-bolly-50 rounded-lg mx-auto w-fit">
            <Repeat size={12} className="text-bolly-500" />
            <p className="text-xs font-medium text-bolly-600">
              {formatEuro(salvadanaio.versamento_ricorrente)}/{salvadanaio.frequenza_versamento === 'settimanale' ? 'settimana' : salvadanaio.frequenza_versamento === 'bisettimanale' ? '2 sett.' : 'mese'}
              {salvadanaio.prossimo_versamento && ` · Prossimo: ${formatData(salvadanaio.prossimo_versamento)}`}
            </p>
          </div>
        )}
      </Card>

      {/* Form versamento rapido */}
      {!salvadanaio.archiviato && (
        <Card className="p-4">
          <p className="font-semibold text-gray-900 text-sm mb-3">Aggiungi versamento</p>
          <div className="flex gap-2 mb-2">
            <div className="flex-1">
              <input type="number" inputMode="decimal" value={importo} onChange={e => setImporto(e.target.value)} placeholder="Importo €" className="w-full p-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-300 focus:border-bolly-500 outline-none text-sm" />
            </div>
            <button onClick={handleVersamento} disabled={!importo || saving} className="px-4 py-2.5 bg-bolly-500 text-white rounded-xl font-medium text-sm disabled:opacity-50 flex items-center gap-1.5">
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
              Versa
            </button>
          </div>
          <input type="text" value={nota} onChange={e => setNota(e.target.value)} placeholder="Nota (opzionale)" className="w-full p-2.5 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-300 focus:border-bolly-500 outline-none text-sm" />
        </Card>
      )}

      {/* Storico versamenti */}
      <div>
        <h2 className="text-sm font-semibold text-gray-900 mb-2">Storico versamenti</h2>
        {versamentiSalvadanaio.length === 0 && <p className="text-sm text-gray-400 text-center py-6">Nessun versamento ancora</p>}
        <div className="space-y-2">
          {versamentiSalvadanaio.map(v => (
            <Card key={v.id} className="p-3">
              <div className="flex items-center justify-between">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-green-600">+{formatEuro(v.importo)}</p>
                    <p className="text-xs text-gray-400">{formatData(v.data)}</p>
                  </div>
                  {v.nota && <p className="text-xs text-gray-500 mt-0.5 truncate">{v.nota}</p>}
                </div>
                <button onClick={(e) => { e.stopPropagation(); setDeletingVersamento(v.id) }} className="p-1.5 rounded-lg hover:bg-red-50 text-gray-300 hover:text-red-500">
                  <Trash2 size={14} />
                </button>
              </div>
            </Card>
          ))}
        </div>
      </div>

      {/* Azioni: Archivia / Riattiva */}
      <button onClick={() => setShowArchiviaConfirm(true)} className={`w-full py-3 rounded-xl font-medium text-sm border ${salvadanaio.archiviato ? 'border-bolly-200 text-bolly-600' : 'border-gray-200 text-gray-500'}`}>
        {salvadanaio.archiviato ? 'Riattiva salvadanaio' : 'Archivia salvadanaio'}
      </button>

      {/* Modali */}
      {deletingVersamento && (
        <div className="!m-0 fixed inset-0 bg-black/40 flex items-center justify-center z-50 px-6">
          <Card className="p-6 w-full max-w-sm">
            <p className="font-semibold text-gray-900 mb-2">Eliminare questo versamento?</p>
            <p className="text-sm text-gray-500 mb-4">L'importo verrà rimosso dal totale del salvadanaio.</p>
            <div className="flex gap-3">
              <button onClick={() => setDeletingVersamento(null)} className="flex-1 py-2.5 border border-gray-200 rounded-xl font-medium text-gray-700">Annulla</button>
              <button onClick={() => handleDeleteVersamento(deletingVersamento)} className="flex-1 py-2.5 bg-red-500 text-white rounded-xl font-medium">Elimina</button>
            </div>
          </Card>
        </div>
      )}

      {showArchiviaConfirm && (
        <div className="!m-0 fixed inset-0 bg-black/40 flex items-center justify-center z-50 px-6">
          <Card className="p-6 w-full max-w-sm">
            <p className="font-semibold text-gray-900 mb-2">{salvadanaio.archiviato ? 'Riattivare il salvadanaio?' : 'Archiviare il salvadanaio?'}</p>
            <p className="text-sm text-gray-500 mb-4">{salvadanaio.archiviato ? 'Potrai aggiungere nuovi versamenti.' : 'Non potrai aggiungere versamenti. Potrai riattivarlo in qualsiasi momento.'}</p>
            <div className="flex gap-3">
              <button onClick={() => setShowArchiviaConfirm(false)} className="flex-1 py-2.5 border border-gray-200 rounded-xl font-medium text-gray-700">Annulla</button>
              <button onClick={handleArchivia} className="flex-1 py-2.5 bg-bolly-500 text-white rounded-xl font-medium">{salvadanaio.archiviato ? 'Riattiva' : 'Archivia'}</button>
            </div>
          </Card>
        </div>
      )}
    </div>
  )
}

// ============================================================
// TRAGUARDI — obiettivi, streak, livelli
// ============================================================

const OBIETTIVI = {
  primo_contratto: { label: 'Primo contratto', icon: FileText, hint: 'Aggiungi il primo contratto', desc: 'Hai mosso il primo passo.' },
  posta_in_arrivo: { label: 'Posta in arrivo', icon: Mail, hint: 'Ricevi la prima bolletta via email automatica', desc: 'La prima bolletta è arrivata da sola.' },
  hub_completo: { label: 'Hub completo', icon: LayoutGrid, hint: 'Contratti in almeno 3 categorie diverse', desc: 'Gestisci almeno 3 categorie.' },
  mese_pulito: { label: 'Mese pulito', icon: CalendarDays, hint: 'Chiudi un mese senza dimenticare scadenze', desc: 'Zero scadenze dimenticate.', ripetibile: true },
  anno_pulito: { label: 'Anno pulito', icon: Trophy, hint: '12 mesi di fila senza dimenticarne una', desc: 'Un anno intero senza saltarne una.' },
  lo_sapevi_prima: { label: 'Lo sapevi prima', icon: Eye, hint: 'Paga in anticipo l\'80% delle bollette del mese', desc: 'Hai gestito le bollette in anticipo.', ripetibile: true },
  risparmiatore: { label: 'Risparmiatore', icon: Leaf, hint: 'Costo unitario in calo per 3 mesi consecutivi', desc: 'Il tuo costo unitario è in calo.' },
  salvadanaio_centrato: { label: 'Salvadanaio centrato', icon: Target, hint: 'Raggiungi l\'obiettivo di un salvadanaio', desc: 'Obiettivo raggiunto.', ripetibile: true },
  split_fatto: { label: 'Split fatto', icon: Split, hint: 'Dividi una spesa con un amico', desc: 'Hai diviso una spesa.' },
  custode: { label: 'Custode', icon: Building2, hint: 'Aggiungi una seconda abitazione', desc: 'Più di un\'abitazione gestita.' }
}
const OBIETTIVI_ORDINE = ['primo_contratto', 'posta_in_arrivo', 'hub_completo', 'mese_pulito', 'anno_pulito', 'lo_sapevi_prima', 'risparmiatore', 'salvadanaio_centrato', 'split_fatto', 'custode']

const LIVELLI_INFO = {
  esploratore: { label: 'Esploratore', icon: Award, color: 'gray', progressColor: '#9CA3AF', bgClass: 'bg-gray-100', textClass: 'text-gray-600', next: 'organizzato' },
  organizzato: { label: 'Organizzato', icon: Award, color: 'teal', progressColor: '#00897B', bgClass: 'bg-bolly-100', textClass: 'text-bolly-700', next: 'maestro' },
  maestro: { label: 'Maestro', icon: Trophy, color: 'amber', progressColor: '#D97706', bgClass: 'bg-amber-100', textClass: 'text-amber-700', next: null }
}

function calcolaRequisitiProssimoLivello(livello, contratti, bollette, salvadanai, streakScadenze, profile) {
  const livelloVal = livello || 'esploratore'
  if (livelloVal === 'maestro') return { progresso: 100, hint: 'Hai raggiunto il massimo livello.', missing: [] }

  if (livelloVal === 'esploratore') {
    const contrattiAttivi = (contratti || []).filter(c => c.attivo !== false).length
    const bolletteAuto = (bollette || []).filter(b => b.fonte === 'email' || b.fonte === 'upload').length
    const onboarding = !!profile?.onboarding_done
    const missing = []
    if (contrattiAttivi < 3) missing.push(`${3 - contrattiAttivi} contratti`)
    if (bolletteAuto < 1) missing.push('una bolletta automatica')
    if (!onboarding) missing.push('completare l\'onboarding')
    const checks = [contrattiAttivi >= 3, bolletteAuto >= 1, onboarding]
    const progresso = Math.round(checks.filter(Boolean).length / checks.length * 100)
    return {
      progresso,
      hint: missing.length === 0 ? 'Pronto a salire al prossimo livello' : `Per Organizzato: manca ${missing.join(', ')}`,
      missing
    }
  }

  // organizzato → maestro
  const streakVal = streakScadenze?.valore_corrente || 0
  const categorie = new Set((contratti || []).filter(c => c.attivo !== false).map(c => c.categoria)).size
  const hubCompleto = categorie >= 3
  const salvadanaiAttivi = (salvadanai || []).filter(s => !s.archiviato).length

  const missing = []
  if (streakVal < 3) missing.push(`streak ${3 - streakVal} mesi (sei a ${streakVal})`)
  if (!hubCompleto) missing.push(`hub completo (${categorie}/3 categorie)`)
  if (salvadanaiAttivi < 1) missing.push('un salvadanaio attivo')
  const checks = [streakVal >= 3, hubCompleto, salvadanaiAttivi >= 1]
  const progresso = Math.round(checks.filter(Boolean).length / checks.length * 100)
  return {
    progresso,
    hint: missing.length === 0 ? 'Pronto per Maestro' : `Per Maestro: ${missing.join(' + ')}`,
    missing
  }
}

// Disegna una fiamma stilizzata su canvas
function drawFlame(ctx, cx, cy, size) {
  ctx.save()
  ctx.translate(cx, cy)
  const s = size / 100
  // Fiamma esterna arancio
  ctx.fillStyle = '#FFA726'
  ctx.beginPath()
  ctx.moveTo(0, -90 * s)
  ctx.bezierCurveTo(-55 * s, -40 * s, -65 * s, 25 * s, -32 * s, 55 * s)
  ctx.bezierCurveTo(-12 * s, 72 * s, 12 * s, 72 * s, 32 * s, 55 * s)
  ctx.bezierCurveTo(65 * s, 25 * s, 55 * s, -40 * s, 0, -90 * s)
  ctx.closePath()
  ctx.fill()
  // Fiamma interna giallo
  ctx.fillStyle = '#FFEB3B'
  ctx.beginPath()
  ctx.moveTo(0, -55 * s)
  ctx.bezierCurveTo(-28 * s, -22 * s, -32 * s, 18 * s, -16 * s, 38 * s)
  ctx.bezierCurveTo(-6 * s, 48 * s, 6 * s, 48 * s, 16 * s, 38 * s)
  ctx.bezierCurveTo(32 * s, 18 * s, 28 * s, -22 * s, 0, -55 * s)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

// Genera un Blob PNG 1080x1080 con la card condivisibile
async function generaImmagineCondivisibile({ streakValore, mese, anno }) {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1080
  const ctx = canvas.getContext('2d')

  // Sfondo teal scuro
  ctx.fillStyle = '#00695C'
  ctx.fillRect(0, 0, 1080, 1080)

  // Sottile pattern: leggero overlay scuro
  ctx.fillStyle = 'rgba(0, 0, 0, 0.07)'
  ctx.fillRect(0, 880, 1080, 200)

  // Logo "Bolly" in alto a sinistra (Pacifico se disponibile)
  ctx.fillStyle = '#ffffff'
  ctx.font = '72px "Pacifico", "Brush Script MT", cursive'
  ctx.textBaseline = 'top'
  ctx.fillText('Bolly', 70, 70)

  // Mese · anno in alto a destra
  const mesi = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']
  const meseLabel = mesi[(mese || (new Date().getMonth() + 1)) - 1] || ''
  ctx.font = '32px system-ui, -apple-system, sans-serif'
  ctx.fillStyle = 'rgba(255,255,255,0.7)'
  ctx.textAlign = 'right'
  ctx.fillText(`${meseLabel} · ${anno || new Date().getFullYear()}`, 1010, 100)

  // Fiamma centrale
  drawFlame(ctx, 540, 470, 220)

  // Numero grande "N mese/i"
  ctx.textAlign = 'center'
  ctx.fillStyle = '#ffffff'
  ctx.font = '700 130px system-ui, -apple-system, sans-serif'
  ctx.textBaseline = 'middle'
  const num = streakValore || 0
  ctx.fillText(`${num} ${num === 1 ? 'mese' : 'mesi'}`, 540, 720)

  // Sottotitolo
  ctx.font = '36px system-ui, -apple-system, sans-serif'
  ctx.fillStyle = 'rgba(255,255,255,0.88)'
  ctx.fillText('senza scadenze dimenticate', 540, 795)

  // Footer
  ctx.font = '26px system-ui, -apple-system, sans-serif'
  ctx.fillStyle = 'rgba(255,255,255,0.65)'
  ctx.fillText('mai più scadenze dimenticate — getbolly.app', 540, 985)

  // Converti in Blob
  return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/png', 0.95))
}

// Sub-componente modale condivisione
function ModaleCondivisione({ streakValore, anno, mese, onClose }) {
  const [imgUrl, setImgUrl] = useState(null)
  const [generando, setGenerando] = useState(true)
  const [condividendo, setCondividendo] = useState(false)
  const [blob, setBlob] = useState(null)

  useEffect(() => {
    let revoke = null
    generaImmagineCondivisibile({ streakValore, anno, mese }).then(b => {
      if (!b) { setGenerando(false); return }
      setBlob(b)
      const url = URL.createObjectURL(b)
      setImgUrl(url)
      revoke = url
      setGenerando(false)
    })
    return () => { if (revoke) URL.revokeObjectURL(revoke) }
  }, [streakValore, anno, mese])

  const handleNativeShare = async () => {
    if (!blob) return
    const file = new File([blob], `bolly-${anno}-${String(mese).padStart(2, '0')}.png`, { type: 'image/png' })
    setCondividendo(true)
    try {
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          text: `${streakValore} ${streakValore === 1 ? 'mese' : 'mesi'} senza scadenze dimenticate su Bolly 🔥 getbolly.app`
        })
        track('riepilogo_condiviso', { metodo: 'native' })
      } else {
        // Fallback: scarica
        handleDownload()
      }
    } catch (e) {
      if (e.name !== 'AbortError') console.error('Errore condivisione:', e)
    }
    setCondividendo(false)
  }

  const handleDownload = () => {
    if (!imgUrl) return
    const a = document.createElement('a')
    a.href = imgUrl
    a.download = `bolly-${anno}-${String(mese).padStart(2, '0')}.png`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    track('riepilogo_condiviso', { metodo: 'download' })
  }

  return (
    <div className="!m-0 fixed inset-0 bg-black/60 flex items-center justify-center z-50 px-4 py-6 overflow-y-auto">
      <Card className="p-5 w-full max-w-sm space-y-4">
        <div className="flex items-center justify-between">
          <p className="font-semibold text-gray-900">Condividi il tuo mese</p>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400">
            <X size={18} />
          </button>
        </div>

        <div className="aspect-square rounded-xl bg-gray-100 overflow-hidden flex items-center justify-center">
          {generando && <Loader2 size={32} className="animate-spin text-gray-300" />}
          {imgUrl && <img src={imgUrl} alt="Anteprima condivisione" className="w-full h-full object-cover" />}
        </div>

        <p className="text-xs text-gray-400 text-center">Nessuna cifra viene condivisa. Solo lo streak.</p>

        <button
          onClick={handleNativeShare}
          disabled={!blob || condividendo}
          className="w-full py-3 rounded-xl text-white font-medium flex items-center justify-center gap-2 disabled:opacity-50"
          style={{ background: '#00897B' }}
        >
          {condividendo ? <Loader2 size={18} className="animate-spin" /> : <Share2 size={18} />}
          Condividi
        </button>

        <button onClick={handleDownload} disabled={!imgUrl} className="w-full py-2.5 rounded-xl bg-gray-100 text-gray-700 text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50">
          <Download size={16} /> Salva immagine
        </button>
      </Card>
    </div>
  )
}

function SchermataTraguardi({ traguardi, streakScadenze, profile, onBack, onRefresh }) {
  const [showShare, setShowShare] = useState(false)

  useEffect(() => {
    trackScreen('traguardi')
    // Quando si entra in schermata, marca i traguardi come visti
    if (onRefresh) onRefresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const livello = profile?.livello || 'esploratore'
  const livelloInfo = LIVELLI_INFO[livello] || LIVELLI_INFO.esploratore
  const LivelloIcon = livelloInfo.icon

  const sbloccatiMap = useMemo(() => {
    const m = {}
    ;(traguardi || []).forEach(t => { m[t.codice] = t })
    return m
  }, [traguardi])

  const streakValore = streakScadenze?.valore_corrente || 0
  const streakRecord = streakScadenze?.valore_record || 0

  return (
    <div className="space-y-5 pb-4">
      <div className="flex items-center justify-between">
        <button onClick={onBack} className="flex items-center gap-1 text-gray-500 text-sm">
          <ChevronLeft size={18} /> Indietro
        </button>
        <div className="flex items-center gap-1.5">
          <h1 className="text-lg font-bold text-gray-900">I miei traguardi</h1>
          <TooltipContestuale
            titolo="I miei traguardi"
            descrizione="La tua progressione su Bolly: streak di scadenze, obiettivi sbloccati e livello attuale. È il modo per rendere divertente gestire le bollette."
            cose={[
              "Streak: giorni consecutivi senza saltare scadenze",
              "Obiettivi: piccole sfide da sbloccare (primo contratto, prima bolletta, ecc.)",
              "Livello: cresce man mano che usi Bolly e completi obiettivi",
              "Tocca un obiettivo bloccato per vedere come sbloccarlo",
              "A fine mese trovi qui il riepilogo condivisibile"
            ]}
          />
        </div>
        <div className="w-12" />
      </div>

      {/* Card livello */}
      <Card className={`p-4 ${livelloInfo.bgClass} border-0`}>
        <div className="flex items-center gap-3 mb-3">
          <div
            className="w-12 h-12 rounded-full flex items-center justify-center flex-shrink-0"
            style={{ background: livelloInfo.progressColor }}
          >
            <LivelloIcon size={22} className="text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Il tuo livello</p>
            <p className={`text-xl font-bold ${livelloInfo.textClass}`}>{livelloInfo.label}</p>
          </div>
        </div>
        {/* Nota: la barra è calcolata dal contesto chiamante via prop; qui mostriamo solo hint testuale */}
        <ProgressoLivello livello={livello} />
      </Card>

      {/* Streak primaria */}
      {streakValore > 0 && (
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-amber-100 flex items-center justify-center">
                <Flame size={24} className="text-amber-600" />
              </div>
              <div>
                <p className="text-xs text-gray-500 uppercase tracking-wide">Streak scadenze</p>
                <p className="text-2xl font-bold text-amber-700">{streakValore} {streakValore === 1 ? 'mese' : 'mesi'}</p>
              </div>
            </div>
            <button
              onClick={() => setShowShare(true)}
              className="p-2 rounded-xl bg-bolly-50 text-bolly-600 hover:bg-bolly-100"
              title="Condividi"
            >
              <Share2 size={18} />
            </button>
          </div>
          {streakRecord > streakValore && (
            <p className="text-xs text-gray-400 mt-2">Record personale: {streakRecord} mesi</p>
          )}
        </Card>
      )}

      {streakValore === 0 && (
        <Card className="p-4 text-center">
          <Flame size={28} className="text-gray-200 mx-auto mb-2" />
          <p className="text-sm text-gray-500">La tua streak partirà a fine mese, se non dimentichi scadenze.</p>
        </Card>
      )}

      {/* Bacheca obiettivi */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-900">I miei obiettivi</h2>
          <span className="text-xs text-gray-400">
            {Object.keys(sbloccatiMap).length} / {OBIETTIVI_ORDINE.length}
          </span>
        </div>
        {(() => {
          const sbloccatiList = OBIETTIVI_ORDINE.filter(c => sbloccatiMap[c])
          const bloccatiList = OBIETTIVI_ORDINE.filter(c => !sbloccatiMap[c])
          const renderCard = (codice) => {
            const info = OBIETTIVI[codice]
            const sbloccato = sbloccatiMap[codice]
            const Ico = info.icon
            return (
              <div
                key={codice}
                className={`aspect-square rounded-xl p-3 flex flex-col items-center justify-center text-center ${sbloccato ? 'bg-bolly-50' : 'bg-gray-50'}`}
              >
                <div className={`w-10 h-10 rounded-full flex items-center justify-center mb-2 ${sbloccato ? 'bg-bolly-100' : 'bg-gray-100'}`}>
                  {sbloccato ? <Ico size={18} className="text-bolly-600" /> : <Lock size={16} className="text-gray-300" />}
                </div>
                <p className={`text-xs font-medium leading-tight ${sbloccato ? 'text-bolly-800' : 'text-gray-400'}`}>{info.label}</p>
                {sbloccato && info.ripetibile && sbloccato.contatore > 1 && (
                  <p className="text-[10px] text-bolly-600 mt-0.5">×{sbloccato.contatore}</p>
                )}
                {!sbloccato && (
                  <p className="text-[10px] text-gray-400 mt-1 leading-tight">{info.hint}</p>
                )}
              </div>
            )
          }
          return (
            <>
              {sbloccatiList.length > 0 && (
                <div className="mb-5">
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">
                    Sbloccati ({sbloccatiList.length}/{OBIETTIVI_ORDINE.length})
                  </p>
                  <div className="grid grid-cols-3 gap-3">
                    {sbloccatiList.map(renderCard)}
                  </div>
                </div>
              )}
              {bloccatiList.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">
                    Da sbloccare
                  </p>
                  <div className="grid grid-cols-3 gap-3">
                    {bloccatiList.map(renderCard)}
                  </div>
                </div>
              )}
            </>
          )
        })()}
      </div>

      {showShare && (
        <ModaleCondivisione
          streakValore={streakValore}
          anno={new Date().getFullYear()}
          mese={new Date().getMonth() + 1}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  )
}

// Mostra hint testuale del prossimo livello — è qui per non rendere SchermataTraguardi più pesante
function ProgressoLivello({ livello }) {
  // Lettura dei prerequisiti dal contesto già caricato in App: non passiamo qui i dati, usiamo hint statico.
  // Il calcolo dettagliato è opzionale e potrebbe essere passato come prop in futuro.
  const liv = livello || 'esploratore'
  const next = LIVELLI_INFO[liv]?.next
  if (!next) return <p className="text-xs text-gray-500">Hai raggiunto il livello massimo.</p>
  const hints = {
    esploratore: 'Per Organizzato: 3 contratti + 1 bolletta automatica + onboarding',
    organizzato: 'Per Maestro: streak 3 mesi + hub completo + 1 salvadanaio attivo'
  }
  return <p className="text-xs text-gray-600">{hints[liv]}</p>
}

function RiepilogoMensile({ target, streakScadenze, profile, onBack }) {
  const oggi = new Date()
  const anno = target?.anno || oggi.getFullYear()
  const mese = target?.mese || (oggi.getMonth() + 1)
  const [dati, setDati] = useState(null)
  const [loading, setLoading] = useState(true)
  const [showShare, setShowShare] = useState(false)

  useEffect(() => {
    trackScreen('riepilogo')
    track('riepilogo_aperto', { anno, mese })
    getRiepilogoMensile(anno, mese)
      .then(d => setDati(d))
      .catch(e => console.error('Errore riepilogo:', e))
      .finally(() => setLoading(false))
  }, [anno, mese])

  const mesi = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']
  const meseLabel = mesi[mese - 1] || ''
  const streakVal = dati?.streak_scadenze ?? streakScadenze?.valore_corrente ?? 0

  return (
    <div className="space-y-5 pb-4">
      <div className="flex items-center justify-between">
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100 text-gray-500">
          <X size={20} />
        </button>
        <div className="text-center">
          <p className="text-[11px] text-gray-400 uppercase tracking-wide">Il tuo mese</p>
          <h1 className="text-xl font-bold text-gray-900 capitalize">{meseLabel} in pillole</h1>
        </div>
        <TooltipContestuale
          titolo="Riepilogo mensile"
          descrizione="Un riassunto rapido del mese: cosa hai speso, quante bollette hai pagato in tempo e quali obiettivi hai sbloccato. Ottimo da condividere."
          cose={[
            "Totale speso e numero di bollette pagate in tempo",
            "Streak corrente e nuovi traguardi del mese",
            "Tocca Condividi per generare un'immagine pronta per social o messaggio",
            "Disponibile dal 1° giorno del mese successivo"
          ]}
        />
      </div>

      {loading && (
        <div className="text-center py-12">
          <Loader2 size={28} className="animate-spin text-gray-300 mx-auto" />
        </div>
      )}

      {!loading && dati && (
        <>
          {/* Hero — caso "mese vuoto": niente bollette */}
          {(dati.bollette || 0) === 0 && (
            <div className="p-6 text-center rounded-2xl shadow-sm" style={{ background: '#F3F4F6' }}>
              <CalendarDays size={48} className="text-gray-300 mx-auto mb-2" />
              <p className="text-base font-semibold text-gray-700">Niente da raccontare per {meseLabel}</p>
              <p className="text-sm text-gray-500 mt-1">In questo mese non risultano bollette scadute. Il riepilogo torna utile a fine mese.</p>
            </div>
          )}

          {/* Hero — caso "mese con bollette" */}
          {(dati.bollette || 0) > 0 && (
            <div className="p-6 text-center rounded-2xl shadow-sm" style={{ background: '#00897B' }}>
              <Flame size={56} className="text-white mx-auto mb-2" />
              <p className="text-3xl font-bold text-white">{streakVal} {streakVal === 1 ? 'mese' : 'mesi'} di fila</p>
              <p className="text-sm mt-1" style={{ color: 'rgba(255,255,255,0.9)' }}>
                {(dati.saltate || 0) === 0
                  ? 'Zero scadenze dimenticate'
                  : `${dati.saltate} ${(dati.saltate || 0) === 1 ? 'scadenza saltata' : 'scadenze saltate'}`}
              </p>
            </div>
          )}

          {/* Metriche */}
          <div className="grid grid-cols-2 gap-3">
            <MetricCard label="Pagato" value={formatEuro(Number(dati.importo_pagato || 0))} />
            <MetricCard
              label="vs mese prima"
              value={dati.delta_perc_vs_mese_prec === null || dati.delta_perc_vs_mese_prec === undefined
                ? '—'
                : `${dati.delta_perc_vs_mese_prec > 0 ? '+' : ''}${dati.delta_perc_vs_mese_prec}%`}
              positive={dati.delta_perc_vs_mese_prec !== null && dati.delta_perc_vs_mese_prec < 0}
            />
            <MetricCard label="Bollette" value={String(dati.bollette || 0)} />
            <MetricCard label="In anticipo" value={`${dati.in_anticipo || 0}/${dati.bollette || 0}`} />
          </div>

          {/* Bottone Condividi */}
          {streakVal > 0 && (
            <button
              onClick={() => setShowShare(true)}
              className="w-full py-3 rounded-xl bg-bolly-500 text-white font-medium flex items-center justify-center gap-2"
            >
              <Share2 size={18} />
              Condividi il mio mese
            </button>
          )}
        </>
      )}

      {showShare && (
        <ModaleCondivisione
          streakValore={streakVal}
          anno={anno}
          mese={mese}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  )
}

function MetricCard({ label, value, positive }) {
  return (
    <div className="bg-gray-50 rounded-xl p-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className={`text-lg font-bold mt-0.5 ${positive ? 'text-green-700' : 'text-gray-900'}`}>{value}</p>
    </div>
  )
}

function MenuPanel({ profile, session, onBack, onLogout, onNavigate, onUpdateProfile, abitazioni, onRefreshAbitazioni, amiciCount, richiesteCount, pianoInfo = { isPremium: true }, onShowPaywall, referralStats }) {
  const [copied, setCopied] = useState(false)
  const [faqSectionOpen, setFaqSectionOpen] = useState(false)
  const [faqOpen, setFaqOpen] = useState(null)
  const [editingNome, setEditingNome] = useState(false)
  const [nomeValue, setNomeValue] = useState(profile?.nome || '')
  const [savingNome, setSavingNome] = useState(false)
  const [pushActive, setPushActive] = useState(null)
  const [pushLoading, setPushLoading] = useState(false)
  const [showAbitazioneForm, setShowAbitazioneForm] = useState(false)
  const [editingAbitazione, setEditingAbitazione] = useState(null)
  const [abitazioneNome, setAbitazioneNome] = useState('')
  const [abitazioneIcona, setAbitazioneIcona] = useState('Home')
  const [abitazioneIndirizzo, setAbitazioneIndirizzo] = useState('')
  const [savingAbitazione, setSavingAbitazione] = useState(false)
  const [deletingAbitazione, setDeletingAbitazione] = useState(null)
  const [exportingData, setExportingData] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [deleteStep, setDeleteStep] = useState(0) // 0=niente, 1=primo alert, 2=conferma finale

  const handleExportData = async () => {
    setExportingData(true)
    try {
      const { data: { session: s } } = await supabase.auth.getSession()
      if (!s?.access_token) { alert('Sessione scaduta. Effettua di nuovo il login.'); return }
      const resp = await fetch('/api/export-data', {
        headers: { 'Authorization': `Bearer ${s.access_token}` }
      })
      if (!resp.ok) throw new Error('Errore server')
      const blob = await resp.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `bolly-export-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('Errore export:', e)
      alert('Errore durante l\'esportazione. Riprova.')
    }
    setExportingData(false)
  }

  const handleDeleteAccount = async () => {
    setDeletingAccount(true)
    try {
      const { data: { session: s } } = await supabase.auth.getSession()
      if (!s?.access_token) { alert('Sessione scaduta. Effettua di nuovo il login.'); return }
      const resp = await fetch('/api/delete-account', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${s.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ conferma: 'ELIMINA' })
      })
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}))
        throw new Error(err.error || 'Errore server')
      }
      // Account eliminato — logout forzato
      await supabase.auth.signOut()
      window.location.reload()
    } catch (e) {
      console.error('Errore eliminazione account:', e)
      alert('Errore: ' + e.message)
      setDeletingAccount(false)
      setDeleteStep(0)
    }
  }

  const handleSaveAbitazione = async () => {
    const trimmed = abitazioneNome.trim()
    if (!trimmed) return
    setSavingAbitazione(true)
    try {
      if (editingAbitazione) {
        await updateAbitazione(editingAbitazione.id, { nome: trimmed, icona: abitazioneIcona, indirizzo: abitazioneIndirizzo.trim() || null })
      } else {
        await createAbitazione({ nome: trimmed, icona: abitazioneIcona, indirizzo: abitazioneIndirizzo.trim() || null })
        track('abitazione_aggiunta', { totale: (abitazioni?.length || 0) + 1 })
      }
      setShowAbitazioneForm(false)
      setEditingAbitazione(null)
      setAbitazioneNome('')
      setAbitazioneIcona('Home')
      setAbitazioneIndirizzo('')
      if (onRefreshAbitazioni) await onRefreshAbitazioni()
    } catch (e) { console.error('Errore salvataggio abitazione:', e) }
    setSavingAbitazione(false)
  }

  const handleDeleteAbitazione = async (id) => {
    try {
      await deleteAbitazione(id)
      setDeletingAbitazione(null)
      if (onRefreshAbitazioni) await onRefreshAbitazioni()
    } catch (e) { console.error('Errore eliminazione abitazione:', e) }
  }

  const openEditAbitazione = (ab) => {
    setEditingAbitazione(ab)
    setAbitazioneNome(ab.nome)
    setAbitazioneIcona(ab.icona || 'Home')
    setAbitazioneIndirizzo(ab.indirizzo || '')
    setShowAbitazioneForm(true)
  }

  const openNewAbitazione = () => {
    setEditingAbitazione(null)
    setAbitazioneNome('')
    setAbitazioneIcona('Home')
    setAbitazioneIndirizzo('')
    setShowAbitazioneForm(true)
  }

  const handleSaveNome = async () => {
    const trimmed = nomeValue.trim()
    if (!trimmed || trimmed === profile?.nome) { setEditingNome(false); return }
    setSavingNome(true)
    try {
      await supabase.from('profiles').update({ nome: trimmed }).eq('id', session.user.id)
      if (onUpdateProfile) onUpdateProfile({ ...profile, nome: trimmed })
      setEditingNome(false)
    } catch (e) { console.error('Errore aggiornamento nome:', e) }
    setSavingNome(false)
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(profile?.email_dedicata || '')
      track('indirizzo_copiato', { dove: 'menu' })
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      console.error('Errore copia:', e)
    }
  }

  // Controlla stato notifiche push
  useEffect(() => {
    isPushSubscribed().then(active => setPushActive(active))
  }, [])

  const handleActivatePush = async () => {
    setPushLoading(true)
    try {
      console.log('🔔 Attivazione push per user:', session.user.id)
      const success = await subscribeToPush(session.user.id)
      console.log('🔔 Risultato subscribeToPush:', success)
      if (success && window.posthog) window.posthog.capture('push_attivate')
      setPushActive(success)
      if (!success) {
        alert('Non è stato possibile attivare le notifiche. Controlla i permessi del browser per questo sito.')
      }
    } catch (e) {
      console.error('Errore attivazione push:', e)
      alert('Errore attivazione: ' + e.message)
    }
    setPushLoading(false)
  }

  const faqItems = [
    { q: 'Cos\'è Bolly?', a: 'Bolly è un portafoglio contratti che ti permette di aggregare tutti i tuoi contratti ricorrenti (utenze, abbonamenti, assicurazioni, finanziamenti) in un unico posto. Ricevi le bollette, visualizzi le scadenze e non dimentichi più un pagamento.' },
    { q: 'Come funziona l\'email dedicata?', a: 'Con l\'iscrizione ricevi un indirizzo Bolly tutto tuo (es. nome.xxxx@mail.getbolly.app): le bollette che arrivano lì entrano da sole nell\'app. Puoi dare quell\'indirizzo al fornitore, oppure tenere la tua email e inoltrarci solo le bollette. Trovi i passaggi qui nel Menu, sotto "Il tuo indirizzo Bolly".' },
    { q: 'Quanti contratti posso aggiungere?', a: 'Tutti quelli che vuoi: anche con il piano gratuito i contratti sono illimitati.' },
    { q: 'I miei dati sono al sicuro?', a: 'Sì. Bolly non accede ai contenuti delle tue bollette per finalità diverse dall\'erogazione del servizio e non condivide i tuoi dati con terze parti per finalità commerciali. I dati sono protetti e archiviati in modo sicuro.' },
    { q: 'Bolly effettua pagamenti per me?', a: 'No. Bolly è uno strumento di gestione e promemoria. Non ha accesso ai tuoi conti correnti e non effettua pagamenti. Ti aiuta a ricordare le scadenze e a tenere tutto organizzato.' },
    { q: 'Come cancello il mio account?', a: 'Scorri in fondo a questa pagina e tocca "Elimina il mio account". Dopo una doppia conferma, tutti i tuoi dati (contratti, bollette, PDF, spese) verranno eliminati definitivamente.' },
  ]

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <h1 className="text-xl font-bold text-gray-900">Menu</h1>
          <TooltipContestuale
            titolo="Menu"
            descrizione="Il tuo profilo Bolly e tutte le impostazioni: abitazioni, programma referral, privacy, supporto e gestione account."
            cose={[
              "Tocca il tuo nome per modificarlo",
              "Gestisci le tue abitazioni (utile se hai più di una casa)",
              "Invita un amico col tuo codice referral e guadagnate entrambi mesi gratis",
              "Da qui esci dall'account o lo elimini definitivamente con export dati",
              "Trovi anche privacy policy, termini e contatti supporto"
            ]}
          />
        </div>
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100">
          <X size={22} className="text-gray-500" />
        </button>
      </div>

      {/* Profilo utente */}
      <Card className="p-4">
        <div className="flex items-center gap-3">
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center shadow-md flex-shrink-0"
            style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}
          >
            <span className="text-white font-pacifico" style={{ fontSize: '28px', lineHeight: 1 }}>
              {profile?.nome?.[0]?.toUpperCase() || 'U'}
            </span>
          </div>
          <div className="flex-1 min-w-0">
            {editingNome ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={nomeValue}
                  onChange={e => setNomeValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleSaveNome(); if (e.key === 'Escape') setEditingNome(false) }}
                  autoFocus
                  className="text-lg font-semibold text-gray-900 border-b-2 border-bolly-500 outline-none bg-transparent w-full py-0.5"
                  placeholder="Il tuo nome"
                />
                <button onClick={handleSaveNome} disabled={savingNome} className="p-1.5 rounded-lg bg-bolly-500 text-white flex-shrink-0 disabled:opacity-50">
                  {savingNome ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                </button>
                <button onClick={() => { setEditingNome(false); setNomeValue(profile?.nome || '') }} className="p-1.5 rounded-lg bg-gray-100 text-gray-500 flex-shrink-0">
                  <X size={16} />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-gray-900">{profile?.nome || 'Utente'}</h2>
                <button onClick={() => { setNomeValue(profile?.nome || ''); setEditingNome(true) }} className="p-1 rounded-lg hover:bg-gray-100 text-gray-400">
                  <Pencil size={14} />
                </button>
              </div>
            )}
            <p className="text-sm text-gray-500 truncate">{session?.user?.email}</p>
          </div>
        </div>
      </Card>

      {/* Email dedicata */}
      <Card className="p-4">
        <div className="flex items-center gap-2 mb-2">
          <Mail size={18} className="text-bolly-500" />
          <h3 className="font-semibold text-gray-900 text-sm">Il tuo indirizzo Bolly</h3>
        </div>
        <div className="bg-gray-50 rounded-xl p-3 flex items-center gap-2 border border-gray-100">
          <span className="font-mono text-sm text-gray-800 break-all flex-1">
            {profile?.email_dedicata || 'Non ancora impostato'}
          </span>
          <button
            onClick={handleCopy}
            disabled={!profile?.email_dedicata}
            className="p-2 rounded-lg bg-white border border-gray-200 hover:bg-gray-50 flex-shrink-0 disabled:opacity-50"
            title="Copia indirizzo"
          >
            {copied ? (
              <Check size={16} className="text-green-600" />
            ) : (
              <Copy size={16} className="text-gray-600" />
            )}
          </button>
        </div>
        <button
          onClick={() => onNavigate('arrivo-bollette')}
          className="w-full mt-2 py-2.5 flex items-center justify-between text-sm font-medium text-bolly-600 text-left"
        >
          Fai arrivare le bollette da sole
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </Card>

      {/* Piano attuale */}
      {(() => {
        const isPremium = pianoInfo.isPremium
        const isInTrial = pianoInfo.isInTrial
        const giorni = pianoInfo.giorniRimasti
        const pianoLabel = pianoInfo.inBeta
          ? 'Premium · incluso gratis durante la beta'
          : isPremium
            ? (isInTrial ? `Trial — ${giorni} ${giorni === 1 ? 'giorno rimasto' : 'giorni rimasti'}` : 'Premium')
            : 'Gratuito'
        const pianoBg = isPremium ? '#00897B18' : '#F3F4F6'
        const pianoColor = isPremium ? '#00695C' : '#6B7280'
        const pianoIconBg = isPremium ? '#00897B' : '#9CA3AF'
        return (
          <Card className="p-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: pianoBg }}>
                {isPremium
                  ? <Award size={20} style={{ color: '#00897B' }} />
                  : <Lock size={20} style={{ color: '#9CA3AF' }} />
                }
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-gray-900 text-sm">Piano attuale</p>
                <p className="text-xs font-medium" style={{ color: pianoColor }}>{pianoLabel}</p>
              </div>
              {!isPremium && (
                <button
                  onClick={onShowPaywall}
                  className="text-white text-xs font-bold px-3 py-1.5 rounded-xl flex-shrink-0"
                  style={{ background: 'linear-gradient(135deg, #00897B, #00695C)' }}
                >
                  Upgrade
                </button>
              )}
              {isPremium && !isInTrial && (
                <span className="text-xs font-bold px-2.5 py-1 rounded-full" style={{ background: '#00897B18', color: '#00695C' }}>
                  Attivo
                </span>
              )}
              {isInTrial && giorni !== null && giorni <= 7 && (
                <button
                  onClick={onShowPaywall}
                  className="text-white text-xs font-bold px-3 py-1.5 rounded-xl flex-shrink-0"
                  style={{ background: 'linear-gradient(135deg, #00897B, #00695C)' }}
                >
                  Passa a Premium
                </button>
              )}
            </div>
            {isInTrial && giorni !== null && (
              <div className="mt-3">
                <div className="w-full bg-gray-100 rounded-full h-1.5">
                  <div
                    className="h-1.5 rounded-full transition-all"
                    style={{ background: '#00897B', width: `${Math.min(100, Math.max(5, (giorni / 30) * 100))}%` }}
                  />
                </div>
                <p className="text-xs text-gray-400 mt-1.5">Il trial scade tra {giorni} {giorni === 1 ? 'giorno' : 'giorni'} · Passa a Premium per continuare</p>
              </div>
            )}
          </Card>
        )
      })()}

      {/* Invita un amico */}
      {(() => {
        const codice = referralStats?.codice || profile?.codice_referral || ''
        const link = codice ? `https://getbolly.app?ref=${codice}` : ''
        const invitati = referralStats?.invitati || 0
        const completati = referralStats?.completati || 0
        const handleShare = () => {
          if (!link) return
          if (navigator.share) {
            navigator.share({
              title: 'Bolly — gestisci le tue bollette',
              text: 'Prova Bolly e ottieni 2 mesi Premium gratis! Usa il mio codice personale:',
              url: link
            }).catch(() => {})
          } else {
            navigator.clipboard.writeText(link).then(() => alert('Link copiato!')).catch(() => {})
          }
        }
        const handleCopyCode = () => {
          if (!codice) return
          navigator.clipboard.writeText(codice).then(() => alert('Codice copiato!')).catch(() => {})
        }
        return (
          <Card className="p-4">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: '#FFF3E0' }}>
                <Gift size={20} style={{ color: '#F57C00' }} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-gray-900 text-sm">Invita un amico</p>
                <p className="text-xs text-gray-500">Tu: 1 mese gratis · Il tuo amico: 2 mesi gratis</p>
              </div>
            </div>

            {/* Codice referral */}
            {codice ? (
              <button
                onClick={handleCopyCode}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl mb-3 active:scale-[0.98] transition-transform"
                style={{ background: '#FFF8F0', border: '1.5px dashed #F57C00' }}
              >
                <span className="font-mono font-bold tracking-widest text-base" style={{ color: '#E65100', letterSpacing: '0.15em' }}>{codice}</span>
                <div className="flex items-center gap-1 text-xs font-medium" style={{ color: '#F57C00' }}>
                  <Copy size={13} />
                  <span>copia</span>
                </div>
              </button>
            ) : (
              <div className="w-full h-10 rounded-xl mb-3 bg-gray-100 animate-pulse" />
            )}

            {/* Bottone condividi */}
            <button
              onClick={handleShare}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-semibold text-white mb-3 active:scale-[0.98] transition-transform"
              style={{ background: 'linear-gradient(135deg, #F57C00, #E65100)' }}
            >
              <Share2 size={16} />
              Condividi il tuo link
            </button>

            {/* Contatori */}
            <div className="flex gap-3">
              <div className="flex-1 rounded-xl py-2 text-center" style={{ background: '#F9FAFB' }}>
                <p className="text-lg font-bold text-gray-900">{invitati}</p>
                <p className="text-xs text-gray-400">invitati</p>
              </div>
              <div className="flex-1 rounded-xl py-2 text-center" style={{ background: '#F0FDF4' }}>
                <p className="text-lg font-bold" style={{ color: '#16A34A' }}>{completati}</p>
                <p className="text-xs" style={{ color: '#4ADE80' }}>premi ottenuti</p>
              </div>
            </div>
          </Card>
        )
      })()}

      {/* I miei amici */}
      <Card className="p-4 cursor-pointer active:scale-[0.98] transition-transform" onClick={() => onNavigate('amici')}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-purple-100 rounded-xl flex items-center justify-center">
              <Users size={20} className="text-purple-600" />
            </div>
            <div>
              <p className="font-semibold text-gray-900 text-sm">I miei amici</p>
              <p className="text-xs text-gray-500">{amiciCount || 0} {amiciCount === 1 ? 'amico' : 'amici'}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {richiesteCount > 0 && (
              <span className="w-5 h-5 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">{richiesteCount}</span>
            )}
            <ChevronRight size={20} className="text-gray-400" />
          </div>
        </div>
      </Card>

      {/* I miei traguardi */}
      <Card className="p-4 cursor-pointer active:scale-[0.98] transition-transform" onClick={() => onNavigate('traguardi')}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-bolly-100 rounded-xl flex items-center justify-center">
              <Award size={20} className="text-bolly-600" />
            </div>
            <div>
              <p className="font-semibold text-gray-900 text-sm">I miei traguardi</p>
              <p className="text-xs text-gray-500">Livello, streak e obiettivi</p>
            </div>
          </div>
          <ChevronRight size={20} className="text-gray-400" />
        </div>
      </Card>

      {/* I miei salvadanai */}
      <Card className="p-4 cursor-pointer active:scale-[0.98] transition-transform" onClick={() => onNavigate('salvadanai')}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-amber-100 rounded-xl flex items-center justify-center">
              <PiggyBank size={20} className="text-amber-600" />
            </div>
            <div>
              <p className="font-semibold text-gray-900 text-sm">I miei salvadanai</p>
              <p className="text-xs text-gray-500">Fondi di risparmio</p>
            </div>
          </div>
          <ChevronRight size={20} className="text-gray-400" />
        </div>
      </Card>

      {/* Le mie abitazioni */}
      <Card className="p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Building2 size={18} className="text-bolly-500" />
            <h3 className="font-semibold text-gray-900 text-sm">Le mie abitazioni</h3>
          </div>
          <button
            onClick={() => {
              if (!pianoInfo.isPremium && abitazioni.length >= 1) { onShowPaywall(); return }
              openNewAbitazione()
            }}
            className="p-1.5 rounded-lg bg-bolly-50 text-bolly-600 hover:bg-bolly-100"
          >
            {(!pianoInfo.isPremium && abitazioni.length >= 1) ? <Lock size={16} /> : <Plus size={16} />}
          </button>
        </div>

        {(!abitazioni || abitazioni.length === 0) && !showAbitazioneForm && (
          <div className="text-center py-4">
            <Home size={28} className="text-gray-300 mx-auto mb-2" />
            <p className="text-sm text-gray-400">Nessuna abitazione aggiunta</p>
            <p className="text-xs text-gray-300 mt-1">Aggiungi le tue case per organizzare i contratti</p>
          </div>
        )}

        {abitazioni && abitazioni.length > 0 && (
          <div className="space-y-2 mb-2">
            {abitazioni.map(ab => {
              const iconInfo = getIconaAbitazione(ab.icona)
              const AbIcon = iconInfo.icon
              return (
                <div key={ab.id} className="flex items-center gap-3 p-3 rounded-xl bg-gray-50">
                  <div className="w-10 h-10 rounded-xl bg-bolly-100 flex items-center justify-center flex-shrink-0">
                    <AbIcon size={20} className="text-bolly-600" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">{ab.nome}</p>
                    {ab.indirizzo && <p className="text-xs text-gray-400 truncate">{ab.indirizzo}</p>}
                  </div>
                  <button onClick={() => openEditAbitazione(ab)} className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-400">
                    <Pencil size={14} />
                  </button>
                  <button onClick={() => setDeletingAbitazione(ab)} className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500">
                    <Trash2 size={14} />
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {/* Form nuova/modifica abitazione */}
        {showAbitazioneForm && (
          <div className="mt-2 p-3 rounded-xl bg-bolly-50 border border-bolly-100 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-bolly-700">{editingAbitazione ? 'Modifica abitazione' : 'Nuova abitazione'}</p>
              <button onClick={() => { setShowAbitazioneForm(false); setEditingAbitazione(null) }} className="p-1 rounded-lg hover:bg-bolly-100 text-bolly-400">
                <X size={16} />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Nome *</label>
              <input
                type="text"
                value={abitazioneNome}
                onChange={e => setAbitazioneNome(e.target.value)}
                placeholder="es. Casa Milano, Casa al mare..."
                autoFocus
                className="w-full px-3 py-2 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Tipologia</label>
              <div className="flex gap-2">
                {ICONE_ABITAZIONE.map(ic => {
                  const IcIcon = ic.icon
                  const isAltroCategory = ic.id === 'MapPin'
                  const isSelectedDirect = abitazioneIcona === ic.id
                  const isAltroSubSelected = isAltroCategory && ICONE_ALTRO.some(a => a.id === abitazioneIcona)
                  const isActive = isSelectedDirect || isAltroSubSelected
                  return (
                    <button
                      key={ic.id}
                      onClick={() => setAbitazioneIcona(ic.id)}
                      className={`flex-1 flex flex-col items-center gap-1 py-2 rounded-xl text-xs border transition-colors ${isActive ? 'bg-bolly-100 border-bolly-300 text-bolly-700' : 'border-gray-200 text-gray-500 bg-white'}`}
                    >
                      <IcIcon size={18} />
                      <span className="leading-tight">{ic.label}</span>
                    </button>
                  )
                })}
              </div>
              {(abitazioneIcona === 'MapPin' || ICONE_ALTRO.some(a => a.id === abitazioneIcona)) && (
                <div className="flex gap-2 mt-2">
                  {ICONE_ALTRO.map(ic => {
                    const IcIcon = ic.icon
                    return (
                      <button
                        key={ic.id}
                        onClick={() => setAbitazioneIcona(ic.id)}
                        className={`flex-1 flex flex-col items-center gap-1 py-2 rounded-xl text-xs border transition-colors ${abitazioneIcona === ic.id ? 'bg-bolly-100 border-bolly-300 text-bolly-700' : 'border-gray-200 text-gray-500 bg-white'}`}
                      >
                        <IcIcon size={18} />
                        <span className="leading-tight">{ic.label}</span>
                      </button>
                    )
                  })}
                  <button
                    onClick={() => setAbitazioneIcona('MapPin')}
                    className={`flex-1 flex flex-col items-center gap-1 py-2 rounded-xl text-xs border transition-colors ${abitazioneIcona === 'MapPin' ? 'bg-bolly-100 border-bolly-300 text-bolly-700' : 'border-gray-200 text-gray-500 bg-white'}`}
                  >
                    <MapPin size={18} />
                    <span className="leading-tight">Generico</span>
                  </button>
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Indirizzo (opzionale)</label>
              <input
                type="text"
                value={abitazioneIndirizzo}
                onChange={e => setAbitazioneIndirizzo(e.target.value)}
                placeholder="es. Via Roma 1, Milano"
                className="w-full px-3 py-2 rounded-xl border border-gray-200 focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none text-sm"
              />
            </div>
            <button
              onClick={handleSaveAbitazione}
              disabled={savingAbitazione || !abitazioneNome.trim()}
              className="w-full py-2.5 bg-bolly-500 text-white font-semibold rounded-xl text-sm disabled:opacity-40"
            >
              {savingAbitazione ? 'Salvataggio...' : editingAbitazione ? 'Salva modifiche' : 'Aggiungi abitazione'}
            </button>
          </div>
        )}

        {/* Modale conferma eliminazione abitazione */}
        {deletingAbitazione && (
          <div className="!m-0 fixed inset-0 bg-black/40 flex items-center justify-center z-50 px-6" onClick={() => setDeletingAbitazione(null)}>
            <div className="bg-white rounded-2xl p-6 w-full max-w-sm shadow-xl" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-gray-900 mb-2">Eliminare "{deletingAbitazione.nome}"?</h3>
              <p className="text-sm text-gray-500 mb-4">I contratti associati a questa abitazione non verranno eliminati, ma perderanno l'associazione.</p>
              <div className="flex gap-3">
                <button onClick={() => setDeletingAbitazione(null)} className="flex-1 py-2.5 rounded-xl border border-gray-200 font-medium text-gray-700 text-sm">Annulla</button>
                <button onClick={() => handleDeleteAbitazione(deletingAbitazione.id)} className="flex-1 py-2.5 rounded-xl bg-red-500 text-white font-medium text-sm">Elimina</button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Notifiche push */}
      <Card className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <Bell size={18} className="text-bolly-500" />
          <h3 className="font-semibold text-gray-900 text-sm">Notifiche push</h3>
        </div>
        {pushActive === null ? (
          <div className="flex items-center gap-2 py-2">
            <Loader2 size={16} className="animate-spin text-gray-400" />
            <span className="text-sm text-gray-400">Verifica in corso...</span>
          </div>
        ) : pushActive ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 py-2">
              <div className="w-2 h-2 rounded-full bg-green-500" />
              <span className="text-sm text-green-700">Notifiche attive su questo dispositivo</span>
            </div>
            <button
              onClick={handleActivatePush}
              disabled={pushLoading}
              className="text-xs text-gray-400 underline"
            >
              {pushLoading ? 'Riattivazione...' : 'Problemi? Riattiva notifiche'}
            </button>
          </div>
        ) : (
          <div>
            <p className="text-sm text-gray-500 mb-3">Le notifiche non sono attive su questo dispositivo. Attivale per ricevere avvisi sulle bollette in scadenza.</p>
            <button
              onClick={handleActivatePush}
              disabled={pushLoading}
              className="w-full py-2.5 rounded-xl text-sm font-medium text-white disabled:opacity-50"
              style={{ background: 'linear-gradient(145deg, #00897B, #00695C)' }}
            >
              {pushLoading ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 size={16} className="animate-spin" />
                  Attivazione...
                </span>
              ) : (
                'Attiva notifiche'
              )}
            </button>
          </div>
        )}
      </Card>

      {/* Informazioni e supporto */}
      <Card className="p-4">
        <h3 className="font-semibold text-gray-900 text-sm mb-3">Informazioni e supporto</h3>
        <div className="space-y-1">
          {/* FAQ compatta */}
          <div>
            <button
              onClick={() => { setFaqSectionOpen(!faqSectionOpen); setFaqOpen(null) }}
              className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors"
            >
              <HelpCircle size={18} className="text-bolly-500" />
              <span className="text-sm text-gray-700">Domande frequenti</span>
              <ChevronDown size={16} className={`text-gray-400 ml-auto transition-transform ${faqSectionOpen ? 'rotate-180' : ''}`} />
            </button>
            {faqSectionOpen && (
              <div className="ml-3 mr-1 mb-2 border-l-2 border-bolly-100 pl-3">
                {faqItems.map((item, i) => (
                  <div key={i}>
                    <button
                      onClick={() => setFaqOpen(faqOpen === i ? null : i)}
                      className="w-full flex items-center justify-between py-2.5 px-2 rounded-lg hover:bg-gray-50 transition-colors text-left"
                    >
                      <span className="text-sm text-gray-700 pr-2">{item.q}</span>
                      <ChevronDown size={14} className={`text-gray-300 flex-shrink-0 transition-transform ${faqOpen === i ? 'rotate-180' : ''}`} />
                    </button>
                    {faqOpen === i && (
                      <div className="px-2 pb-2.5">
                        <p className="text-sm text-gray-500 leading-relaxed">{item.a}</p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          <button onClick={() => onNavigate('termini')} className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors">
            <FileText size={18} className="text-bolly-500" />
            <span className="text-sm text-gray-700">Termini e Condizioni</span>
            <ChevronRight size={16} className="text-gray-400 ml-auto" />
          </button>
          <a href="https://www.iubenda.com/privacy-policy/40178798" target="_blank" rel="noopener noreferrer" className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors">
            <Shield size={18} className="text-bolly-500" />
            <span className="text-sm text-gray-700">Privacy Policy</span>
            <ExternalLink size={14} className="text-gray-400 ml-auto" />
          </a>
          <a href="https://www.iubenda.com/privacy-policy/40178798/cookie-policy" target="_blank" rel="noopener noreferrer" className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors">
            <FileText size={18} className="text-bolly-500" />
            <span className="text-sm text-gray-700">Cookie Policy</span>
            <ExternalLink size={14} className="text-gray-400 ml-auto" />
          </a>
          <a href="https://www.iubenda.com/privacy-policy/40178798/cookie-policy" target="_blank" rel="noopener noreferrer" className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors">
            <Shield size={18} className="text-bolly-500" />
            <span className="text-sm text-gray-700">Preferenze cookie</span>
            <ExternalLink size={14} className="text-gray-400 ml-auto" />
          </a>
          <a href="mailto:support@getbolly.app" className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors">
            <MessageCircle size={18} className="text-bolly-500" />
            <span className="text-sm text-gray-700">Contattaci</span>
            <ExternalLink size={14} className="text-gray-400 ml-auto" />
          </a>
        </div>
      </Card>

      {/* I miei dati */}
      <Card className="p-4">
        <h3 className="font-semibold text-gray-900 text-sm mb-3">I miei dati</h3>
        <button
          onClick={handleExportData}
          disabled={exportingData}
          className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors disabled:opacity-50"
        >
          {exportingData ? <Loader2 size={18} className="text-bolly-500 animate-spin" /> : <Download size={18} className="text-bolly-500" />}
          <span className="text-sm text-gray-700">{exportingData ? 'Esportazione in corso...' : 'Esporta i miei dati'}</span>
        </button>
        <button
          onClick={() => setDeleteStep(1)}
          className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-red-50 transition-colors mt-1"
        >
          <AlertOctagon size={18} className="text-red-500" />
          <span className="text-sm text-red-600 font-medium">Elimina il mio account</span>
        </button>
      </Card>

      {/* Modale eliminazione account — Step 1 */}
      {deleteStep === 1 && (
        <div className="!m-0 fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setDeleteStep(0)}>
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center">
                <AlertOctagon size={24} className="text-red-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900">Elimina account</h3>
            </div>
            <p className="text-sm text-gray-600 mb-2">Stai per eliminare definitivamente il tuo account Bolly. Verranno cancellati:</p>
            <ul className="text-sm text-gray-600 mb-4 space-y-1 ml-4">
              <li>- Tutti i tuoi contratti e bollette</li>
              <li>- Spese, salvadanai e versamenti</li>
              <li>- Amicizie e split condivisi</li>
              <li>- PDF caricati e notifiche</li>
              <li>- Il tuo account di accesso</li>
            </ul>
            <p className="text-sm text-gray-600 mb-4">Hai dato a un fornitore il tuo indirizzo Bolly? Prima rimetti la tua email sul suo sito, altrimenti le prossime bollette andranno perse.</p>
            <p className="text-sm font-semibold text-red-600 mb-5">Questa operazione non può essere annullata.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setDeleteStep(0)}
                className="flex-1 py-2.5 bg-gray-100 text-gray-700 font-medium rounded-xl hover:bg-gray-200 transition-colors"
              >
                Annulla
              </button>
              <button
                onClick={() => setDeleteStep(2)}
                className="flex-1 py-2.5 bg-red-600 text-white font-medium rounded-xl hover:bg-red-700 transition-colors"
              >
                Continua
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modale eliminazione account — Step 2 (conferma finale) */}
      {deleteStep === 2 && (
        <div className="!m-0 fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setDeleteStep(0)}>
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="text-center mb-5">
              <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-3">
                <AlertOctagon size={32} className="text-red-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">Sei sicuro?</h3>
              <p className="text-sm text-gray-600">Questa è l'ultima conferma. Tutti i tuoi dati verranno eliminati per sempre.</p>
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => setDeleteStep(0)}
                disabled={deletingAccount}
                className="flex-1 py-2.5 bg-gray-100 text-gray-700 font-medium rounded-xl hover:bg-gray-200 transition-colors disabled:opacity-50"
              >
                No, torna indietro
              </button>
              <button
                onClick={handleDeleteAccount}
                disabled={deletingAccount}
                className="flex-1 py-2.5 bg-red-600 text-white font-medium rounded-xl hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {deletingAccount ? <><Loader2 size={16} className="animate-spin" /> Eliminazione...</> : 'Elimina tutto'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Logout */}
      <button
        onClick={onLogout}
        className="w-full py-3 bg-red-50 text-red-600 font-semibold rounded-xl border border-red-100 flex items-center justify-center gap-2 hover:bg-red-100 transition-colors"
      >
        <LogOut size={18} />
        Esci dall'account
      </button>
      <div className="h-4" />
    </div>
  )
}

// ============================================================
// FAI ARRIVARE LE BOLLETTE DA SOLE (28 dic 2026)
// ============================================================

function GuidaArrivo({ titolo, strada, children }) {
  return (
    <details
      className="group border-t border-gray-100"
      onToggle={e => { if (e.currentTarget.open) track('guida_inoltro_aperta', { strada }) }}
    >
      <summary className="flex items-center justify-between py-3 text-sm font-medium text-bolly-600 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        {titolo}
        <ChevronDown size={16} className="transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="pb-3 space-y-3 text-sm text-gray-700 leading-relaxed">{children}</div>
    </details>
  )
}

function ArrivoBollette({ indirizzo, onBack }) {
  const [copiato, setCopiato] = useState(false)

  const copia = async () => {
    try {
      await navigator.clipboard.writeText(indirizzo)
      track('indirizzo_copiato', { dove: 'guida' })
      setCopiato(true)
      setTimeout(() => setCopiato(false), 2000)
    } catch (e) {
      console.error('Errore copia:', e)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <button onClick={onBack} aria-label="Torna al Menu" className="p-2 rounded-xl hover:bg-gray-100">
          <ChevronLeft size={22} className="text-gray-700" aria-hidden="true" />
        </button>
        <h1 className="text-xl font-bold text-gray-900">Fai arrivare le bollette da sole</h1>
      </div>

      <Card className="p-4">
        <p className="text-sm text-gray-600 mb-3">Le bollette che arrivano a questo indirizzo entrano nell'app da sole.</p>
        <p className="font-mono text-sm text-gray-800 break-all bg-gray-50 rounded-xl p-3 border border-gray-100">{indirizzo || 'Non ancora impostato'}</p>
        <button
          onClick={copia}
          disabled={!indirizzo}
          className="w-full mt-3 py-3 bg-bolly-500 text-white font-semibold rounded-xl flex items-center justify-center gap-2 disabled:opacity-50"
        >
          {copiato ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
          <span aria-live="polite">{copiato ? 'Copiato' : 'Copia indirizzo'}</span>
        </button>
        <p className="text-xs text-gray-500 mt-3">Vuoi solo provare? Apri l'email con la tua ultima bolletta e inoltrala a questo indirizzo.</p>
      </Card>

      <p className="text-sm font-semibold text-gray-900 pt-1">Per le prossime, scegli una strada</p>

      <Card className="p-4 pb-1">
        <div className="flex items-center gap-2">
          <Building2 size={18} className="text-bolly-500 flex-shrink-0" aria-hidden="true" />
          <h2 className="font-semibold text-gray-900 text-sm">Dai l'indirizzo Bolly al fornitore</h2>
        </div>
        <p className="text-sm text-gray-600 mt-2 mb-3">Si fa anche dal telefono, una volta per ogni fornitore. Le bollette arrivano a Bolly e non più nella tua casella.</p>
        <GuidaArrivo titolo="Come si fa" strada="fornitore">
          <ol className="list-decimal pl-5 space-y-2">
            <li>Copia il tuo indirizzo Bolly.</li>
            <li>Entra nell'area clienti del fornitore e cerca "bolletta web", "bolletta digitale" o "dati di contatto".</li>
            <li>Metti l'indirizzo Bolly come email per ricevere le bollette e salva.</li>
            <li>Se il fornitore manda un'email di conferma, la trovi in Bolly: tocca <strong>Inbox</strong>, poi <strong>Comunicazioni</strong>.</li>
          </ol>
          <p className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-3">Cambia solo l'email delle bollette, non quella con cui accedi al sito. Se il fornitore ne accetta una sola, scegli l'inoltro.</p>
        </GuidaArrivo>
      </Card>

      <Card className="p-4 pb-1">
        <div className="flex items-center gap-2">
          <Mail size={18} className="text-bolly-500 flex-shrink-0" aria-hidden="true" />
          <h2 className="font-semibold text-gray-900 text-sm">Inoltra dalla tua email</h2>
        </div>
        <p className="text-sm text-gray-600 mt-2 mb-3">Le bollette continuano ad arrivare a te e una copia va a Bolly. Si imposta meglio dal computer. A Bolly arrivano solo le email dei fornitori che scegli.</p>
        <GuidaArrivo titolo="Con Gmail" strada="gmail">
          <ol className="list-decimal pl-5 space-y-2">
            <li>Dal computer apri Gmail, tocca l'ingranaggio in alto a destra e poi "Visualizza tutte le impostazioni".</li>
            <li>Nella scheda "Inoltro e POP/IMAP" scegli "Aggiungi un indirizzo di inoltro" e incolla l'indirizzo Bolly.</li>
            <li>Gmail manda a Bolly un'email di verifica. Aprila da <strong>Inbox</strong>, poi <strong>Comunicazioni</strong>, tocca il primo link e poi "Conferma". L'altro link più in basso serve ad annullare.</li>
            <li>Torna in Gmail e aggiorna la pagina. Lascia l'inoltro generale disattivato, altrimenti a Bolly arriva tutta la posta.</li>
            <li>Nella barra di ricerca apri le opzioni di ricerca e scrivi in "Da" l'indirizzo che ti manda le bollette.</li>
            <li>Scegli "Crea filtro", spunta "Inoltralo", seleziona l'indirizzo Bolly e conferma.</li>
          </ol>
          <p>Per un altro fornitore basta un nuovo filtro: ripeti gli ultimi due passaggi.</p>
        </GuidaArrivo>
        <GuidaArrivo titolo="Con Outlook" strada="outlook">
          <ol className="list-decimal pl-5 space-y-2">
            <li>Dal computer apri Outlook, poi "Impostazioni", "Posta", "Regole".</li>
            <li>Scegli "Aggiungi regola" e dalle un nome, per esempio "Bollette".</li>
            <li>Come condizione scegli "Da" e scrivi l'indirizzo che ti manda le bollette.</li>
            <li>Come azione scegli "Reindirizza a" e incolla l'indirizzo Bolly.</li>
            <li>Salva.</li>
          </ol>
          <p>Per un altro fornitore aggiungi una nuova regola.</p>
        </GuidaArrivo>
      </Card>
    </div>
  )
}

// ============================================================
// TERMINI E CONDIZIONI
// ============================================================

function TerminiCondizioni({ onBack }) {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <button onClick={onBack} className="p-2 rounded-xl hover:bg-gray-100">
          <ChevronLeft size={22} className="text-gray-700" />
        </button>
        <h1 className="text-xl font-bold text-gray-900">Termini e Condizioni</h1>
      </div>

      <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100 space-y-5 text-sm text-gray-700 leading-relaxed">
        <p className="text-xs text-gray-400">Ultimo aggiornamento: 6 novembre 2026</p>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Descrizione del servizio</h3>
          <p>Bolly è un servizio di gestione personale dei contratti ricorrenti e delle bollette. Permette agli utenti di aggregare in un unico luogo i propri contratti (utenze domestiche, abbonamenti, assicurazioni, finanziamenti, bollettini PA, tasse), ricevere e archiviare le bollette, e visualizzare le scadenze imminenti.</p>
          <p className="mt-2">Bolly NON è un comparatore di offerte, NON effettua pagamenti per conto dell'utente e NON ha accesso ai conti correnti o strumenti di pagamento dell'utente.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Piano Free</h3>
          <p>Il servizio è attualmente offerto in versione gratuita, con contratti illimitati e le seguenti limitazioni: 1 solo intestatario per account, storico bollette limitato a 12 mesi.</p>
          <p className="mt-2">Il Titolare si riserva il diritto di introdurre piani a pagamento con funzionalità aggiuntive. In tal caso, le funzionalità del piano gratuito potranno essere modificate con preavviso di almeno 30 giorni.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Analisi automatizzata delle bollette</h3>
          <p>Bolly utilizza sistemi di intelligenza artificiale (Claude, fornito da Anthropic) per estrarre automaticamente i dati dalle bollette caricate o inoltrate dall'utente (importo, scadenza, fornitore, categoria). Per farlo, il contenuto della bolletta viene inviato ad Anthropic PBC (Stati Uniti), che lo tratta per conto del Titolare al solo scopo di estrarre questi dati.</p>
          <p className="mt-2">L'utente riconosce e accetta che: l'estrazione automatica potrebbe contenere errori o imprecisioni; l'utente è responsabile della verifica dei dati estratti prima di fare affidamento su di essi; Bolly mette a disposizione strumenti per la correzione manuale dei dati estratti erroneamente; il Titolare non è responsabile per eventuali danni derivanti da errori nell'estrazione automatica dei dati.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Notifiche di scadenza</h3>
          <p>Bolly fornisce promemoria sulle scadenze delle bollette a scopo puramente informativo. Il Titolare NON garantisce la tempestività o la ricezione delle notifiche, la correttezza delle date di scadenza, né l'assenza di malfunzionamenti tecnici che possano impedire l'invio delle notifiche.</p>
          <p className="mt-2">L'utente rimane l'unico responsabile del pagamento delle proprie bollette nei termini previsti. Bolly non si assume alcuna responsabilità per ritardi nei pagamenti, more, interessi o altri danni derivanti dal mancato o ritardato invio di notifiche.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Indirizzo email dedicato</h3>
          <p>Al momento della registrazione, Bolly assegna all'utente un indirizzo email dedicato (es. nome.xxxx@mail.getbolly.app) per la ricezione automatica delle bollette.</p>
          <p className="mt-2">L'utente si impegna a utilizzare l'indirizzo dedicato esclusivamente per l'inoltro di bollette e fatture personali, a non divulgare l'indirizzo a terzi non autorizzati e a non utilizzare il servizio per ricevere contenuti illegali o non pertinenti. Il Titolare si riserva il diritto di disattivare l'indirizzo dedicato in caso di utilizzo improprio.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Contenuti caricati</h3>
          <p>L'utente è l'unico responsabile dei contenuti (PDF, dati, informazioni) caricati o inoltrati al servizio. L'utente garantisce di avere il diritto di caricare tali contenuti e che questi non violano diritti di terzi.</p>
          <p className="mt-2">Bolly non accede ai contenuti delle bollette per finalità diverse dall'erogazione del servizio e non condivide i dati degli utenti con terze parti per finalità commerciali.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Cancellazione account</h3>
          <p>L'utente può cancellare il proprio account in qualsiasi momento. La cancellazione comporta l'eliminazione di tutti i contratti e bollette salvati, l'eliminazione di tutti i file PDF archiviati, la disattivazione dell'indirizzo email dedicato e l'eliminazione completa dei dati personali entro 30 giorni. La cancellazione è irreversibile.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Limitazione di responsabilità</h3>
          <p>Il servizio è fornito "così com'è" (as is). Il Titolare non garantisce che il servizio sia privo di errori, interruzioni o malfunzionamenti. Il Titolare non è responsabile per perdita di dati dovuta a cause tecniche, indisponibilità temporanea del servizio o danni indiretti derivanti dall'utilizzo del servizio.</p>
          <p className="mt-2">La responsabilità massima del Titolare è in ogni caso limitata all'importo eventualmente pagato dall'utente per il servizio nei 12 mesi precedenti l'evento dannoso.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Modifiche ai termini</h3>
          <p>Il Titolare si riserva il diritto di modificare i presenti Termini e Condizioni in qualsiasi momento. Le modifiche saranno comunicate all'utente con almeno 15 giorni di preavviso tramite l'applicazione. L'utilizzo continuato del servizio dopo la comunicazione delle modifiche costituisce accettazione delle stesse.</p>
        </div>

        <div>
          <h3 className="font-semibold text-gray-900 mb-2">Legge applicabile e foro competente</h3>
          <p>I presenti Termini sono regolati dalla legge italiana. Per qualsiasi controversia sarà competente il Foro di Reggio Emilia.</p>
        </div>

        <div className="pt-3 border-t border-gray-100">
          <p className="text-xs text-gray-500">Per domande o chiarimenti: <a href="mailto:support@getbolly.app" className="text-bolly-500 underline">support@getbolly.app</a></p>
        </div>
      </div>
    </div>
  )
}

// ============================================================
// BOLLETTE ORFANE
// ============================================================

function OrfanaCard({ bolletta, contratti, onUpdate, onDelete, onCreaContrattoPreCompilato }) {
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [suggestionDismissed, setSuggestionDismissed] = useState(false)
  const [acceptingMatch, setAcceptingMatch] = useState(false)
  const [form, setForm] = useState({
    contratto_id: bolletta.contratto_id || '',
    importo: bolletta.importo || '',
    scadenza: bolletta.scadenza || '',
    descrizione_libera: bolletta.descrizione_libera || '',
  })
  const update = (f, v) => setForm(p => ({ ...p, [f]: v }))

  // Caso 2 — suggerimento AI
  const suggStato = bolletta.suggerimento_stato
  const suggContrattoId = bolletta.suggerimento_contratto_id
  const suggDati = bolletta.suggerimento_dati_estratti
  const suggMotivo = bolletta.suggerimento_motivo
  const suggConfidenza = bolletta.suggerimento_confidenza
  const contrattoSuggerito = suggContrattoId ? contratti.find(c => c.id === suggContrattoId) : null
  const showSuggPending = suggStato === 'pending' && !suggestionDismissed
  const showSuggMatch = suggStato === 'done' && contrattoSuggerito && !suggestionDismissed
  const showSuggCreaNuovo = suggStato === 'done' && !contrattoSuggerito && suggDati && suggDati.fornitore && !suggestionDismissed

  const handleAcceptMatch = async () => {
    if (!contrattoSuggerito) return
    setAcceptingMatch(true)
    try {
      await onUpdate(bolletta.id, {
        contratto_id: contrattoSuggerito.id,
        importo: suggDati?.importo_euro || form.importo ? Number(suggDati?.importo_euro || form.importo) : null,
        scadenza: suggDati?.data_scadenza || form.scadenza || null,
        descrizione_libera: form.descrizione_libera || (suggDati?.fornitore ? suggDati.fornitore : null),
        stato_elaborazione: 'ok',
      })
      if (window.posthog) window.posthog.capture('orfana_suggerimento_accettato', {
        confidenza: suggConfidenza,
      })
    } catch (e) { console.error(e) }
    setAcceptingMatch(false)
  }

  const handleDismissSuggerimento = () => {
    setSuggestionDismissed(true)
    if (window.posthog) window.posthog.capture('orfana_suggerimento_rifiutato', {
      confidenza: suggConfidenza,
      tipo: contrattoSuggerito ? 'match' : 'crea_nuovo',
    })
  }

  const handleCreaNuovo = () => {
    if (!suggDati || !onCreaContrattoPreCompilato) return
    // Mappa dati_estratti su forma FormContratto
    const mapped = {
      categoria: suggDati.categoria || '',
      fornitore: suggDati.fornitore || '',
      domiciliazione: suggDati.metodo_pagamento === 'rid',
      ricorrente: !!(suggDati.importo_euro && Number(suggDati.importo_euro) > 0),
      importo_ricorrente: suggDati.importo_euro ? String(suggDati.importo_euro) : '',
      frequenza: 'mensile',
    }
    if (window.posthog) window.posthog.capture('orfana_crea_nuovo_contratto')
    onCreaContrattoPreCompilato(mapped)
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await onUpdate(bolletta.id, {
        contratto_id: form.contratto_id ? Number(form.contratto_id) : null,
        importo: form.importo ? parseFloat(form.importo) : null,
        scadenza: form.scadenza || null,
        descrizione_libera: form.descrizione_libera || null,
        stato_elaborazione: 'ok',
      })
    } catch (e) { console.error(e) }
    setSaving(false)
  }

  const canSave = form.contratto_id && form.importo && form.scadenza
  const hasExtractedData = !!(bolletta.importo || bolletta.scadenza || bolletta.descrizione_libera || bolletta.contratto_id)
  const motivoLabel = bolletta.stato_elaborazione === 'errore_parsing' && hasExtractedData
    ? 'Dati incompleti — controlla e completa'
    : ({
        errore_parsing: 'PDF non letto correttamente',
        orfana: 'Nessun contratto collegato',
        incompleta: 'Dati incompleti',
      }[bolletta.stato_elaborazione] || 'Da sistemare')

  return (
    <Card className="p-4 border-amber-200">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <AlertTriangle size={18} className="text-amber-500 flex-shrink-0" />
          <span className="text-sm font-medium text-amber-700">{motivoLabel}</span>
        </div>
        {confirmDelete ? (
          <div className="flex items-center gap-1">
            <button onClick={() => setConfirmDelete(false)} className="text-xs px-2 py-1 rounded-lg text-gray-500">Annulla</button>
            <button onClick={() => { onDelete(bolletta.id); setConfirmDelete(false) }} className="text-xs px-2 py-1 rounded-lg bg-red-100 text-red-600 font-medium">Elimina</button>
          </div>
        ) : (
          <button onClick={() => setConfirmDelete(true)} className="p-1.5 rounded-lg text-gray-300 hover:bg-red-50 hover:text-red-500" title="Elimina bolletta">
            <Trash2 size={16} />
          </button>
        )}
      </div>

      {bolletta.pdf_url && (
        <a href={bolletta.pdf_url} target="_blank" rel="noopener noreferrer" onClick={e => apriPdf(e, bolletta.pdf_url)} className="block mb-3">
          <div className="flex items-center gap-2 text-sm text-bolly-600 bg-bolly-50 rounded-xl px-3 py-2 border border-bolly-100 hover:bg-bolly-100">
            <ExternalLink size={16} />
            <span className="font-medium">Apri PDF ricevuto</span>
          </div>
        </a>
      )}

      {/* Banner suggerimento AI — Caso 2 Bollette Orfane */}
      {showSuggPending && (
        <div className="mb-3 p-3 rounded-xl bg-bolly-50 border border-bolly-100 flex items-center gap-2">
          <Loader2 size={16} className="animate-spin text-bolly-600 flex-shrink-0" />
          <p className="text-xs text-bolly-700">Sto leggendo la bolletta per te...</p>
        </div>
      )}

      {showSuggMatch && (
        <div className="mb-3 p-3 rounded-xl bg-green-50 border border-green-200">
          <div className="flex items-start gap-2 mb-2">
            <Sparkles size={18} className="text-green-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-green-800">
                Sembra <span className="underline">{contrattoSuggerito.fornitore}</span>
                {suggConfidenza && <span className="ml-1 text-xs font-normal text-green-600">({suggConfidenza})</span>}
              </p>
              {suggMotivo && <p className="text-xs text-green-700 mt-0.5">{suggMotivo}</p>}
            </div>
          </div>
          <div className="flex gap-2 mt-2">
            <button onClick={handleAcceptMatch} disabled={acceptingMatch}
              className="flex-1 py-2 bg-green-600 text-white text-xs font-semibold rounded-xl disabled:opacity-40 flex items-center justify-center gap-1.5">
              {acceptingMatch ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Conferma
            </button>
            <button onClick={handleDismissSuggerimento} disabled={acceptingMatch}
              className="px-3 py-2 bg-white border border-green-200 text-green-700 text-xs font-medium rounded-xl disabled:opacity-40">
              Scegli altro
            </button>
          </div>
        </div>
      )}

      {showSuggCreaNuovo && (
        <div className="mb-3 p-3 rounded-xl bg-blue-50 border border-blue-200">
          <div className="flex items-start gap-2 mb-2">
            <Sparkles size={18} className="text-blue-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-blue-800">
                Posso creare un contratto <span className="underline">{suggDati.fornitore}</span>
                {suggDati.categoria && <span className="ml-1 text-xs font-normal text-blue-600">({suggDati.categoria})</span>}
              </p>
              <p className="text-xs text-blue-700 mt-0.5">Nessun contratto esistente sembra corrispondere a questa bolletta.</p>
            </div>
          </div>
          <div className="flex gap-2 mt-2">
            <button onClick={handleCreaNuovo}
              className="flex-1 py-2 bg-blue-600 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5">
              <Plus size={14} /> Crea contratto
            </button>
            <button onClick={handleDismissSuggerimento}
              className="px-3 py-2 bg-white border border-blue-200 text-blue-700 text-xs font-medium rounded-xl">
              No grazie
            </button>
          </div>
        </div>
      )}

      <div className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Contratto</label>
          <select value={form.contratto_id} onChange={e => update('contratto_id', e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none">
            <option value="">-- Seleziona contratto --</option>
            {contratti.map(c => (
              <option key={c.id} value={c.id}>{c.fornitore} ({getCategoria(c.categoria).label})</option>
            ))}
          </select>
          {contratti.length === 0 && (
            <p className="text-xs text-gray-400 mt-1">Crea prima un contratto dalla sezione Aggiungi.</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Importo (€)</label>
            <input type="number" step="0.01" value={form.importo} onChange={e => update('importo', e.target.value)} placeholder="0.00"
              className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Scadenza</label>
            <input type="date" value={form.scadenza} onChange={e => update('scadenza', e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none"
              style={{ WebkitAppearance: 'none', colorScheme: 'light' }} />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Descrizione (opzionale)</label>
          <input type="text" value={form.descrizione_libera} onChange={e => update('descrizione_libera', e.target.value)}
            placeholder="Es. Bolletta luce febbraio"
            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:ring-2 focus:ring-bolly-500 focus:border-transparent outline-none" />
        </div>

        <button onClick={handleSave} disabled={saving || !canSave}
          className="w-full py-2.5 bg-bolly-500 text-white text-sm font-semibold rounded-xl disabled:opacity-40">
          {saving ? 'Salvataggio...' : 'Salva e collega'}
        </button>
      </div>
    </Card>
  )
}

function BolletteOrfane({ bollette, contratti, onBack, onUpdateBolletta, onDeleteBolletta, onCreaContrattoPreCompilato }) {
  const orfane = useMemo(() =>
    bollette
      .filter(b => ['errore_parsing', 'orfana', 'incompleta'].includes(b.stato_elaborazione))
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
  , [bollette])

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className="p-2 -ml-2 rounded-xl hover:bg-gray-100">
          <ChevronLeft size={22} className="text-gray-600" />
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <h1 className="text-xl font-bold text-gray-900">Bollette da sistemare</h1>
            <TooltipContestuale
              titolo="Bollette da sistemare"
              descrizione="Bollette arrivate via email o caricate ma a cui manca qualcosa: contratto collegato, importo o scadenza. Bastano pochi tap per completarle."
              cose={[
                "Scegli a quale contratto appartiene la bolletta dal menu",
                "Completa importo o scadenza se l'AI non li ha letti correttamente",
                "Salva per spostarla tra le bollette normali",
                "Elimina se è una bolletta sbagliata o doppia"
              ]}
            />
          </div>
          <p className="text-sm text-gray-500 mt-0.5">
            {orfane.length === 0 ? 'Tutto a posto' : `${orfane.length} da completare`}
          </p>
        </div>
      </div>

      {orfane.length === 0 ? (
        <Card className="p-8 text-center">
          <div className="w-14 h-14 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-3">
            <Check size={28} className="text-green-600" />
          </div>
          <p className="font-semibold text-gray-900">Tutto a posto!</p>
          <p className="text-sm text-gray-500 mt-1">Nessuna bolletta da sistemare al momento.</p>
        </Card>
      ) : (
        <>
          <Card className="p-3 bg-bolly-50 border-bolly-100">
            <p className="text-xs text-bolly-700 leading-relaxed">
              Queste bollette sono arrivate via email ma non sono state lette correttamente. Completa i dati mancanti per archiviarle, oppure eliminale se non sono bollette vere (es. spam, ricevute non pertinenti).
            </p>
          </Card>
          <div className="space-y-3">
            {orfane.map(b => (
              <OrfanaCard key={b.id} bolletta={b} contratti={contratti} onUpdate={onUpdateBolletta} onDelete={onDeleteBolletta} onCreaContrattoPreCompilato={onCreaContrattoPreCompilato} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// Larghezza da computer: qui le schermate larghe e quelle medie, tutto il resto (i moduli) resta in colonna stretta
const LARGHEZZA_COMPUTER = Object.fromEntries([
  ...['dashboard', 'bollette', 'calendario', 'notifiche', 'dettaglio'].map(x => [x, 'lg:max-w-5xl']),
  ...['menu', 'aggiungi', 'amici', 'salvadanai', 'dettaglio-salvadanaio', 'traguardi', 'spese-lista', 'bollette-orfane', 'splits-ricevuti', 'dettaglio-split', 'arrivo-bollette', 'termini'].map(x => [x, 'lg:max-w-2xl']),
])

export default function App() {
  const [showVideoSplash, setShowVideoSplash] = useState(true)
  const [session, setSession] = useState(null)
  const [isRecovery, setIsRecovery] = useState(false)
  const [loading, setLoading] = useState(true)
  // Arrivo da un link email scaduto → apri subito la schermata di accesso con l'avviso
  const [showAuth, setShowAuth] = useState(arrivoDaLinkScaduto)
  // "Tieni o taglia": si apre da getbolly.app/?gioco=1, anche senza account
  const [giocoAperto, setGiocoAperto] = useState(() => new URLSearchParams(window.location.search).get('gioco') === '1')
  const [giocoDaSalvare, setGiocoDaSalvare] = useState(null) // lista di chi deve ancora registrarsi
  const [daGioco, setDaGioco] = useState(null) // lista appena salvata: cambia la partenza dell'onboarding
  const [profile, setProfile] = useState(null)
  const [contratti, setContratti] = useState([])
  const [bollette, setBollette] = useState([])
  const [spese, setSpese] = useState([])
  const [abitazioni, setAbitazioni] = useState([])
  const [amiciCount, setAmiciCount] = useState(0)
  const [richiesteCount, setRichiesteCount] = useState(0)
  const [splits, setSplits] = useState([])
  const [splitsRicevuti, setSplitsRicevuti] = useState([])
  const [dbNotifiche, setDbNotifiche] = useState([])
  const [salvadanai, setSalvadanai] = useState([])
  const [versamenti, setVersamenti] = useState([])
  const [selectedSalvadanaiId, setSelectedSalvadanaiId] = useState(null)
  const [editingSalvadanaio, setEditingSalvadanaio] = useState(null)
  const [traguardi, setTraguardi] = useState([])
  const [streakScadenze, setStreakScadenze] = useState(null)
  const [riepilogoMese, setRiepilogoMese] = useState(null) // {anno, mese} target per RiepilogoMensile
  const [splitTarget, setSplitTarget] = useState(null) // { tipo: 'spesa'|'bolletta', id, importo, descrizione }
  const [selectedSplitId, setSelectedSplitId] = useState(null)
  const [showPaywall, setShowPaywall] = useState(false)
  const [filtroAbitazione, setFiltroAbitazione] = useState(null) // null = tutte
  const [screen, setScreen] = useState('dashboard')
  const [selectedContrattoId, setSelectedContrattoId] = useState(null)
  const [editingContratto, setEditingContratto] = useState(null)
  // Caso 2 Orfane: dati da pre-compilare in FormContratto quando l'utente accetta il suggerimento "Crea nuovo contratto"
  const [precompFromOrfana, setPrecompFromOrfana] = useState(null)
  const [spesaDataPrecompilata, setSpesaDataPrecompilata] = useState(null)
  const [editingSpesa, setEditingSpesa] = useState(null)
  const [lastSeenNotificheCount, setLastSeenNotificheCount] = useState(() => {
    const saved = localStorage.getItem('bolly_seen_notifiche_count')
    return saved ? parseInt(saved, 10) : 0
  })
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [lastSeenInboxTime, setLastSeenInboxTime] = useState(() => {
    const saved = localStorage.getItem('bolly_seen_inbox_time')
    return saved || new Date().toISOString()
  })
  const scrollRef = useRef(null)
  const [sharedPdfStatus, setSharedPdfStatus] = useState(null) // null, 'uploading', 'processing', 'success', 'error'
  const [sharedPdfError, setSharedPdfError] = useState(null)
  const [referralStats, setReferralStats] = useState(null)

  useEffect(() => {
    requestAnimationFrame(() => scrollRef.current?.scrollTo(0, 0))
    if (screen) trackScreen(screen)
  }, [screen])

  // Referral: cattura ?ref=CODICE all'apertura dell'app e salva in localStorage
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const ref = params.get('ref')
    if (ref && ref.length >= 4) {
      localStorage.setItem('bolly_ref', ref.toUpperCase())
      window.history.replaceState({}, '', '/')
    }
  }, [])

  // Web Share Target: gestisce PDF condiviso da altre app
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (!params.has('shared') || !session?.user?.id) return
    // Pulisci URL
    window.history.replaceState({}, '', '/')

    const handleSharedPdf = async () => {
      try {
        const cache = await caches.open('bolly-shared-files')
        const response = await cache.match('/shared-pdf')
        if (!response) return
        const blob = await response.blob()
        const filename = response.headers.get('X-Filename') || 'condiviso.pdf'
        await cache.delete('/shared-pdf')

        setScreen('dashboard')
        setSharedPdfStatus('uploading')

        const userId = session.user.id
        const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
        const filePath = `${userId}/${timestamp}.pdf`

        const { error: storageError } = await supabase.storage
          .from('bollette-pdf')
          .upload(filePath, blob, { contentType: 'application/pdf' })
        if (storageError) throw new Error('Errore nel caricamento: ' + storageError.message)

        const pdfUrl = `https://iimzetvymamadclfblgy.supabase.co/storage/v1/object/public/bollette-pdf/${filePath}`

        setSharedPdfStatus('processing')
        const attendiBollettaNuova = await preparaAttesaBollettaNuova(userId)
        // 6 nov 2026: passa dalla portineria (Edge Function invia-pdf-make)
        const { error: invioError } = await supabase.functions.invoke('invia-pdf-make', { body: { pdf_url: pdfUrl } })
        if (invioError) throw new Error('Errore nell\'elaborazione')

        if (!(await attendiBollettaNuova())) {
          setSharedPdfStatus('duplicate')
          track('pdf_condiviso_doppione', { fonte: 'web_share_target' })
          setTimeout(() => setSharedPdfStatus(null), 7000)
          return
        }
        setSharedPdfStatus('success')
        track('pdf_condiviso', { fonte: 'web_share_target' })
        setTimeout(async () => { setSharedPdfStatus(null); await loadData() }, 4000)
      } catch (e) {
        console.error('Shared PDF error:', e)
        setSharedPdfStatus('error')
        setSharedPdfError(e.message)
        setTimeout(() => { setSharedPdfStatus(null); setSharedPdfError(null) }, 5000)
      }
    }
    handleSharedPdf()
  }, [session])

  // Gestisce URL ?riepilogo=YYYY-MM (arrivata da push del riepilogo mensile)
  useEffect(() => {
    const checkRiepilogoUrl = () => {
      if (!session) return
      const params = new URLSearchParams(window.location.search)
      const r = params.get('riepilogo')
      if (r && /^\d{4}-\d{2}$/.test(r)) {
        const [anno, mese] = r.split('-').map(Number)
        setRiepilogoMese({ anno, mese })
        setScreen('riepilogo')
        window.history.replaceState({}, '', '/')
      }
    }
    checkRiepilogoUrl()
    window.addEventListener('focus', checkRiepilogoUrl)
    document.addEventListener('visibilitychange', checkRiepilogoUrl)
    return () => {
      window.removeEventListener('focus', checkRiepilogoUrl)
      document.removeEventListener('visibilitychange', checkRiepilogoUrl)
    }
  }, [session])

  // Gestisce URL ?paywall=1 (arrivata dalle email lifecycle Brevo, push, link condivisi)
  useEffect(() => {
    const checkPaywallUrl = () => {
      if (!session) return
      const params = new URLSearchParams(window.location.search)
      if (params.get('paywall') === '1') {
        setShowPaywall(true)
        // Pulisci URL così se l'utente chiude il paywall non riappare al focus
        const cleanUrl = window.location.pathname + window.location.hash
        window.history.replaceState({}, '', cleanUrl)
      }
    }
    checkPaywallUrl()
    window.addEventListener('focus', checkPaywallUrl)
    document.addEventListener('visibilitychange', checkPaywallUrl)
    return () => {
      window.removeEventListener('focus', checkPaywallUrl)
      document.removeEventListener('visibilitychange', checkPaywallUrl)
    }
  }, [session])

  // Se supabase non è configurato, mostra errore
  if (!supabase) {
    return (
      <div className="min-h-screen bg-[#f0f7f6] flex flex-col items-center justify-center px-6">
        <div className="bg-white rounded-2xl shadow-sm border border-red-200 p-6 max-w-sm text-center">
          <div className="w-16 h-16 bg-red-100 rounded-2xl flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="text-red-600" size={32} />
          </div>
          <h2 className="text-lg font-bold text-gray-900 mb-2">Configurazione mancante</h2>
          <p className="text-sm text-gray-600">Le variabili d'ambiente di Supabase non sono configurate. Controlla VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY nelle impostazioni di Vercel.</p>
        </div>
      </div>
    )
  }

  // Auth listener
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session)
      setLoading(false)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session)
      if (event === 'PASSWORD_RECOVERY') {
        setIsRecovery(true)
      }
      // Referral: al primo login registra il codice salvato in localStorage
      if (event === 'SIGNED_IN' && session) {
        const refCode = localStorage.getItem('bolly_ref')
        if (refCode) {
          registraReferral(refCode)
            .then(() => localStorage.removeItem('bolly_ref'))
            .catch(() => {})
        }
        // Carica le stats referral dell'utente
        getReferralStats().then(stats => { if (stats) setReferralStats(stats) }).catch(() => {})
      }
    })
    return () => subscription.unsubscribe()
  }, [])

  // Load data quando utente loggato
  const loadData = useCallback(async () => {
    if (!session) return
    try {
      const { data: prof } = await supabase.from('profiles').select('*').eq('id', session.user.id).single()
      // Prima di setProfile, che fa partire l'onboarding. Se fallisce, l'app si apre lo stesso e si riprova al prossimo avvio
      const lista = await salvaGioco(session).catch(e => { console.error('Lista del gioco non salvata:', e); return null })
      if (lista) setDaGioco(lista)
      setProfile(prof)
      // Analytics: identifica utente
      identifyUser(session.user.id, {
        email: session.user.email,
        nome: prof?.nome || '',
        piano: prof?.piano || 'free',
        onboarding_done: prof?.onboarding_done || false
      })
      const [c, b, s, ab, amici, richieste, esterni, sp, spRicevuti, notifDb, sal, vers, trag, strk] = await Promise.all([
        getContratti(), getBollette(), getSpese(), getAbitazioni(),
        getAmici().catch(() => []),
        getRichiesteRicevute().catch(() => []),
        getContattiEsterni().catch(() => []),
        getSplitsByUser().catch(() => []),
        getSplitsRicevuti().catch(() => []),
        getNotifiche().catch(() => []),
        getSalvadanai().catch(() => []),
        getAllVersamenti().catch(() => []),
        getTraguardi().catch(() => []),
        getStreakScadenze().catch(() => null)
      ])
      setContratti(c)
      setBollette(b)
      setSpese(s)
      setAbitazioni(ab)
      // PostHog (6 nov 2026): proprietà utente per confrontare chi usa l'inoltro email con chi no
      setUserProperties({
        numero_contratti: c.length,
        usa_inoltro_email: b.some(x => x.fonte === 'email' && x.stato_elaborazione === 'ok'),
      })
      setAmiciCount(amici.length + esterni.length)
      setRichiesteCount(richieste.length)
      setSplits(sp)
      setSplitsRicevuti(spRicevuti)
      setDbNotifiche(notifDb)
      setSalvadanai(sal)
      setVersamenti(vers)
      setTraguardi(trag)
      setStreakScadenze(strk)
    } catch (e) { console.error('Errore caricamento dati:', e) }
  }, [session])

  useEffect(() => { loadData() }, [loadData])

  // Registra il Service Worker per le push notifications
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(err => console.error('SW registration failed:', err))
    }
  }, [])

  // Reset badge icona PWA quando l'app viene aperta o torna visibile
  useEffect(() => {
    const resetBadge = () => {
      if (document.visibilityState === 'visible' && navigator.clearAppBadge) {
        navigator.clearAppBadge().catch(() => {})
      }
    }
    // Reset immediato al caricamento
    if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {})
    document.addEventListener('visibilitychange', resetBadge)
    return () => document.removeEventListener('visibilitychange', resetBadge)
  }, [])

  // Mostra onboarding al primo accesso
  useEffect(() => {
    if (session && profile && !profile.onboarding_done) {
      setShowOnboarding(true)
    }
  }, [session, profile])

  // Badge Notifiche e Inbox: conteggi attuali
  const nonLetteDb = dbNotifiche.filter(n => !n.letta).length
  const scadenzeCount = bollette.filter(b => !b.pagata && b.scadenza && b.stato_elaborazione === 'ok' && giorniDa(b.scadenza) <= 7).length
  const currentNotificheCount = scadenzeCount + nonLetteDb
  // Inbox badge: mostra pallino solo se ci sono bollette arrivate DOPO l'ultima apertura di Inbox
  const nuoveBolletteInbox = bollette.filter(b => b.fonte !== 'manuale' && b.created_at && new Date(b.created_at) > new Date(lastSeenInboxTime)).length

  // Overlay video splash: resta sopra a TUTTI gli schermi finché non finisce
  // il video E i dati non sono caricati. Poi slide-left e si smonta.
  const videoSplashOverlay = showVideoSplash ? (
    <VideoSplash dataReady={!loading} onDone={() => setShowVideoSplash(false)} />
  ) : null

  // renderRoot calcola lo schermo da mostrare SENZA l'overlay video: così il
  // VideoSplash resta montato in una posizione stabile (vedi return finale) e
  // NON si rimonta quando loading passa da true a false → niente video che
  // riparte da capo / lampo bianco a metà.
  const chiudiGioco = () => {
    window.history.replaceState({}, '', '/')
    setGiocoAperto(false)
  }
  const salvaDalGioco = async (gioco) => {
    track('gioco_ricordami', { iscritto: !!session })
    if (session) {
      const lista = await salvaGioco(session, gioco)
      if (showOnboarding) setDaGioco(lista)
      await loadData()
      setScreen(gioco.interesse ? 'aggiungi-contratto' : 'dashboard')
    } else {
      ricordaGioco(gioco)
      setGiocoDaSalvare(gioco)
      setShowAuth(true)
    }
    chiudiGioco()
  }

  const renderRoot = () => {
  if (loading) return <SplashScreen />
  if (isRecovery) return <ResetPassword onDone={() => setIsRecovery(false)} />
  if (giocoAperto) return <TieniOTaglia iscritto={!!session} onChiudi={chiudiGioco} onSalva={salvaDalGioco} />
  if (!session && showAuth) return <Auth gioco={giocoDaSalvare} onBack={() => { setShowAuth(false); setGiocoDaSalvare(null) }} />
  if (!session) return <LandingPage onGoToAuth={() => setShowAuth(true)} onGioca={() => setGiocoAperto(true)} />
  if (showOnboarding) return (
    <>
      <Onboarding
        daGioco={daGioco}
        emailDedicata={profile?.email_dedicata}
        userId={session.user.id}
        onComplete={async (schermata) => {
          await supabase.from('profiles').update({ onboarding_done: true }).eq('id', session.user.id)
          track('onboarding_completato')
          if (schermata) setScreen(schermata)
          setShowOnboarding(false)
          await loadData()
        }}
        onCreateContratto={async (form) => {
          const result = await createContratto(form)
          track('contratto_creato', { categoria: form.categoria, fornitore: form.fornitore, dove: 'onboarding', primo: contratti.length === 0 })
          return result
        }}
        onCreateBolletta={async (form) => {
          await createBolletta(form)
        }}
        onCaricaBolletta={(file, contrattoId) => caricaPrimaBolletta(file, contrattoId, session.user.id)}
      />
    </>
  )

  const handleLogout = async () => {
    resetAnalytics()
    await supabase.auth.signOut()
    setContratti([])
    setBollette([])
    setProfile(null)
  }

  const handleSelectContratto = (id) => { setSelectedContrattoId(id); setScreen('dettaglio') }

  const handleSaveContratto = async (form) => {
    await createContratto(form)
    track('contratto_creato', { categoria: form.categoria, fornitore: form.fornitore, dove: 'app', primo: contratti.length === 0 })
    await loadData()
    setScreen('dashboard')
  }

  const handleSaveBolletta = async (form) => {
    // Se manuale libero senza contratto, crea contratto "altro" al volo
    if (!form.contratto_id && form.descrizione_libera) {
      const nuovoContratto = await createContratto({
        categoria: 'altro', fornitore: form.descrizione_libera, intestatario: profile?.nome || '',
        metodo_ricezione: 'email', domiciliazione: false, note: 'Creato da inserimento manuale',
      })
      form.contratto_id = nuovoContratto.id
    }
    // Rimuovi campi che non esistono nella tabella bollette
    const bollettaData = { ...form }
    delete bollettaData.descrizione_libera
    await createBolletta(bollettaData)
    track('bolletta_creata', { fonte: 'manuale' })
    await loadData()
    setScreen(selectedContrattoId ? 'dettaglio' : 'dashboard')
  }

  const handleDeleteContratto = async (id) => {
    await deleteContratto(id)
    await loadData()
    setScreen('dashboard')
  }

  const handleEditContratto = (contratto) => {
    setEditingContratto(contratto)
    setScreen('modifica-contratto')
  }

  const handleUpdateContratto = async (form) => {
    await updateContratto(editingContratto.id, form)
    await loadData()
    setSelectedContrattoId(editingContratto.id)
    setEditingContratto(null)
    setScreen('dettaglio')
  }

  const handleDeleteBolletta = async (id) => {
    await deleteBolletta(id)
    await loadData()
  }

  const handleUpdateBolletta = async (id, updates) => {
    const { error } = await supabase.from('bollette').update(updates).eq('id', id)
    if (error) { console.error('Errore update bolletta:', error); throw error }
    await loadData()
  }

  const handleTogglePagata = async (id) => {
    await togglePagata(id, true)
    await loadData()
  }

  const handleSaveSpesa = async (spesa) => {
    const result = await createSpesa(spesa)
    track('spesa_creata', { categoria: spesa.categoria, importo: spesa.importo })
    await loadData()
    return result
  }

  const handleUpdateSpesa = async (id, updates) => {
    await updateSpesa(id, updates)
    await loadData()
  }

  const handleDeleteSpesa = async (id) => {
    await deleteSpesa(id)
    await loadData()
  }

  const handleEditSpesa = (spesa) => {
    setEditingSpesa(spesa)
    setScreen('modifica-spesa')
  }

  const notificheCount = nonLetteDb
  const showBadgeNotifiche = nonLetteDb > 0
  const showBadgeInbox = nuoveBolletteInbox > 0

  // Piano corrente dell'utente — funzione pura, sicura dopo i return anticipati
  const pianoInfo = getPianoInfo(profile, session?.user?.created_at)

  // Contratti visibili in Dashboard: i primi 3 se free, tutti se premium
  const contrattiPerDashboard = pianoInfo.isPremium
    ? contratti
    : contratti.slice(0, LIMITI_FREE.MAX_CONTRATTI)
  const contrattiNascostiCount = pianoInfo.isPremium
    ? 0
    : Math.max(0, contratti.length - LIMITI_FREE.MAX_CONTRATTI)

  // Handler centralizzato per split: controlla premium prima di procedere
  const handleSplitWithGate = (target) => {
    if (!pianoInfo.isPremium) { setShowPaywall(true); return }
    setSplitTarget(target)
    setScreen('form-split')
  }

  const renderScreen = () => {
    switch (screen) {
      case 'dashboard': return <Dashboard onRefresh={loadData} contratti={contrattiPerDashboard} bollette={bollette} spese={spese} onSelectContratto={handleSelectContratto} onNavigate={setScreen} profile={profile} session={session} onLogout={handleLogout} onDeleteContratto={handleDeleteContratto} onEditContratto={handleEditContratto} onDeleteSpesa={handleDeleteSpesa} onEditSpesa={handleEditSpesa} abitazioni={abitazioni} filtroAbitazione={filtroAbitazione} onSetFiltroAbitazione={setFiltroAbitazione} splits={splits} onSplit={handleSplitWithGate} onViewSplit={(splitId) => { setSelectedSplitId(splitId); setScreen('dettaglio-split') }} richiesteCount={richiesteCount} splitsRicevuti={splitsRicevuti} salvadanai={salvadanai} versamenti={versamenti} streakScadenze={streakScadenze} contrattiNascosti={contrattiNascostiCount} onShowPaywall={() => setShowPaywall(true)} />
      case 'dettaglio': {
        const c = contratti.find(x => x.id === selectedContrattoId)
        if (!c) { setScreen('dashboard'); return null }
        return <DettaglioContratto contratto={c} bollette={bollette.filter(b => b.contratto_id === c.id)} onBack={() => setScreen('dashboard')} onAggiungiBolletta={() => setScreen('aggiungi-bolletta')} onTogglePagata={handleTogglePagata} onDeleteContratto={handleDeleteContratto} onEditContratto={handleEditContratto} onDeleteBolletta={handleDeleteBolletta} abitazioni={abitazioni} splits={splits} onSplit={handleSplitWithGate} onViewSplit={(splitId) => { setSelectedSplitId(splitId); setScreen('dettaglio-split') }} />
      }
      case 'aggiungi':
        return (
          <div className="space-y-6">
            <h1 className="text-xl font-bold text-gray-900">Cosa vuoi aggiungere?</h1>
            <div className="flex flex-col gap-3" style={{ minHeight: 'calc(75vh - 120px)' }}>
              <div className="grid grid-cols-2 gap-3 flex-1">
                <Card className="flex flex-col items-center justify-center text-center active:scale-[0.97] transition-transform relative" onClick={() => {
                  const limite = checkLimiteFree(pianoInfo, contratti)
                  if (limite.bloccato) { setShowPaywall(true); return }
                  setScreen('aggiungi-contratto')
                }}>
                  <div className="w-14 h-14 bg-bolly-100 rounded-xl flex items-center justify-center mb-2"><Repeat size={26} className="text-bolly-500" /></div>
                  <p className="font-semibold text-gray-900">Contratto</p>
                  <p className="text-xs text-gray-400 mt-0.5">Utenze, abbonamenti</p>
                  {!pianoInfo.isPremium && contratti.length >= LIMITI_FREE.MAX_CONTRATTI && (
                    <div className="absolute top-2 right-2 w-5 h-5 rounded-full flex items-center justify-center" style={{ background: '#00897B' }}>
                      <Lock size={11} className="text-white" />
                    </div>
                  )}
                </Card>
                <Card className="flex flex-col items-center justify-center text-center active:scale-[0.97] transition-transform" onClick={() => { setSelectedContrattoId(null); setScreen('aggiungi-bolletta') }}>
                  <div className="w-14 h-14 bg-green-100 rounded-xl flex items-center justify-center mb-2"><CreditCard size={26} className="text-green-600" /></div>
                  <p className="font-semibold text-gray-900">Bolletta</p>
                  <p className="text-xs text-gray-400 mt-0.5">Pagamento</p>
                </Card>
              </div>
              <div className="grid grid-cols-2 gap-3 flex-1">
                <Card className="flex flex-col items-center justify-center text-center active:scale-[0.97] transition-transform" onClick={() => setScreen('aggiungi-spesa')}>
                  <div className="w-14 h-14 bg-purple-100 rounded-xl flex items-center justify-center mb-2"><Wallet size={26} className="text-purple-600" /></div>
                  <p className="font-semibold text-gray-900">Spesa</p>
                  <p className="text-xs text-gray-400 mt-0.5">Quotidiana</p>
                </Card>
                <Card className="flex flex-col items-center justify-center text-center active:scale-[0.97] transition-transform" onClick={() => setScreen('aggiungi-entrata')}>
                  <div className="w-14 h-14 bg-green-100 rounded-xl flex items-center justify-center mb-2"><Banknote size={26} className="text-green-600" /></div>
                  <p className="font-semibold text-gray-900">Entrata</p>
                  <p className="text-xs text-gray-400 mt-0.5">Stipendio, rimborsi</p>
                </Card>
              </div>
              <div className="flex justify-center flex-1">
                <Card className="flex flex-col items-center justify-center text-center active:scale-[0.97] transition-transform w-1/2" onClick={() => setScreen('salvadanai')}>
                  <div className="w-14 h-14 bg-amber-100 rounded-xl flex items-center justify-center mb-2"><PiggyBank size={26} className="text-amber-600" /></div>
                  <p className="font-semibold text-gray-900">Salvadanaio</p>
                  <p className="text-xs text-gray-400 mt-0.5">Fondi risparmio</p>
                </Card>
              </div>
            </div>
          </div>
        )
      case 'aggiungi-contratto': return <FormContratto onSave={handleSaveContratto} onBack={() => { setPrecompFromOrfana(null); setScreen(precompFromOrfana ? 'bollette-orfane' : 'aggiungi') }} session={session} onRefresh={loadData} onGoHome={() => { setPrecompFromOrfana(null); setScreen('dashboard') }} abitazioni={abitazioni} initialForm={precompFromOrfana} />
      case 'aggiungi-luce':
      case 'aggiungi-gas':
      case 'aggiungi-acqua': return <FormContratto categoriaIniziale={screen.replace('aggiungi-', '')} onSave={handleSaveContratto} onBack={() => setScreen('dashboard')} session={session} onRefresh={loadData} onGoHome={() => setScreen('dashboard')} abitazioni={abitazioni} />
      case 'modifica-contratto': return editingContratto ? <FormModificaContratto contratto={editingContratto} onSave={handleUpdateContratto} onBack={() => { setEditingContratto(null); setScreen('dettaglio') }} abitazioni={abitazioni} bollette={bollette} /> : null
      case 'aggiungi-bolletta': return <FormBolletta contratti={contratti} contrattoId={selectedContrattoId} onSave={handleSaveBolletta} onBack={() => selectedContrattoId ? setScreen('dettaglio') : setScreen('aggiungi')} session={session} onRefresh={loadData} onGoHome={() => setScreen('dashboard')} />
      case 'aggiungi-spesa': return <FormSpesa onSave={handleSaveSpesa} onBack={async () => { setSpesaDataPrecompilata(null); await loadData(); setScreen('dashboard') }} dataPrecompilata={spesaDataPrecompilata} pianoInfo={pianoInfo} onShowPaywall={() => setShowPaywall(true)} />
      case 'aggiungi-entrata': return <FormEntrata onSave={handleSaveSpesa} onBack={() => setScreen('dashboard')} />
      case 'modifica-spesa': return editingSpesa ? <FormModificaSpesa spesa={editingSpesa} onSave={handleUpdateSpesa} onBack={() => { setEditingSpesa(null); setScreen('dashboard') }} /> : null
      case 'spese-lista': return <ListaSpese spese={spese} onBack={() => setScreen('dashboard')} onDelete={handleDeleteSpesa} />
      case 'calendario': return <Calendario bollette={bollette} contratti={contratti} spese={spese} onSelectContratto={handleSelectContratto} onAggiungiSpesa={(data) => { setScreen('aggiungi-spesa'); setSpesaDataPrecompilata(data) }} pianoInfo={pianoInfo} onShowPaywall={() => setShowPaywall(true)} />
      case 'bollette': return <StoricoBollette bollette={bollette} contratti={contratti} onSelectContratto={handleSelectContratto} onDeleteBolletta={handleDeleteBolletta} />
      case 'notifiche': return <Notifiche contratti={contratti} bollette={bollette} dbNotifiche={dbNotifiche} onNotificheLette={(updated) => setDbNotifiche(updated)} />
      case 'form-split': return splitTarget ? <FormSplit target={splitTarget} profile={profile} onBack={() => { setSplitTarget(null); setScreen('dashboard') }} onSave={async () => { setSplitTarget(null); await loadData(); setScreen('dashboard') }} /> : null
      case 'dettaglio-split': {
        const sp = splits.find(s => s.id === selectedSplitId)
        if (!sp) { setScreen('dashboard'); return null }
        return <DettaglioSplit split={sp} onBack={() => { setSelectedSplitId(null); setScreen('dashboard') }} onRefresh={loadData} />
      }
      case 'splits-ricevuti': return <SplitsRicevutiScreen splitsRicevuti={splitsRicevuti} onBack={() => setScreen('dashboard')} onRefresh={loadData} profile={profile} />
      case 'amici': return <SchermataAmici onBack={() => setScreen('menu')} session={session} profile={profile} splits={splits} splitsRicevuti={splitsRicevuti} />
      case 'menu': return <MenuPanel profile={profile} session={session} onBack={() => setScreen('dashboard')} onLogout={handleLogout} onNavigate={setScreen} onUpdateProfile={setProfile} abitazioni={abitazioni} onRefreshAbitazioni={async () => { const ab = await getAbitazioni(); setAbitazioni(ab) }} amiciCount={amiciCount} richiesteCount={richiesteCount} pianoInfo={pianoInfo} onShowPaywall={() => setShowPaywall(true)} referralStats={referralStats} />
      case 'arrivo-bollette': return <ArrivoBollette indirizzo={profile?.email_dedicata} onBack={() => setScreen('menu')} />
      case 'termini': return <TerminiCondizioni onBack={() => setScreen('menu')} />
      case 'bollette-orfane': return <BolletteOrfane bollette={bollette} contratti={contratti} onBack={() => setScreen('dashboard')} onUpdateBolletta={handleUpdateBolletta} onDeleteBolletta={handleDeleteBolletta} onCreaContrattoPreCompilato={(dati) => { setPrecompFromOrfana(dati); setScreen('aggiungi-contratto') }} />
      case 'traguardi': return <SchermataTraguardi traguardi={traguardi} streakScadenze={streakScadenze} profile={profile} onBack={() => setScreen('menu')} onRefresh={async () => { await segnaTuttiTraguardiVisti().catch(()=>{}); const t = await getTraguardi(); setTraguardi(t) }} />
      case 'riepilogo': return <RiepilogoMensile target={riepilogoMese} streakScadenze={streakScadenze} profile={profile} onBack={() => setScreen('dashboard')} />
      case 'salvadanai': return <SchermataSalvadanai salvadanai={salvadanai} versamenti={versamenti} onBack={() => setScreen('menu')} onNavigate={(s, id) => { if (id) setSelectedSalvadanaiId(id); setScreen(s) }} onRefresh={loadData} />
      case 'aggiungi-salvadanaio': return <FormSalvadanaio onSave={async (data) => { await createSalvadanaio(data); await loadData(); setScreen('salvadanai') }} onBack={() => setScreen('salvadanai')} editData={editingSalvadanaio} />
      case 'modifica-salvadanaio': {
        const salEd = salvadanai.find(s => s.id === selectedSalvadanaiId)
        return salEd ? <FormSalvadanaio onSave={async (data) => { await updateSalvadanaio(salEd.id, data); setEditingSalvadanaio(null); await loadData(); setScreen('dettaglio-salvadanaio') }} onBack={() => { setEditingSalvadanaio(null); setScreen('dettaglio-salvadanaio') }} editData={salEd} /> : null
      }
      case 'dettaglio-salvadanaio': {
        const salDet = salvadanai.find(s => s.id === selectedSalvadanaiId)
        if (!salDet) { setScreen('salvadanai'); return null }
        return <DettaglioSalvadanaio salvadanaio={salDet} versamenti={versamenti} onBack={() => { setSelectedSalvadanaiId(null); setScreen('salvadanai') }} onRefresh={loadData} onNavigateEdit={() => { setEditingSalvadanaio(salDet); setScreen('modifica-salvadanaio') }} />
      }
      default: return null
    }
  }

  // Usate sia dalla barra in basso (telefono) sia dal menu a sinistra (computer)
  const apriInbox = () => { setScreen('bollette'); const now = new Date().toISOString(); setLastSeenInboxTime(now); try { localStorage.setItem('bolly_seen_inbox_time', now) } catch(e) {} }
  const apriNotifiche = () => { setScreen('notifiche'); if (navigator.clearAppBadge) navigator.clearAppBadge(); dbNotifiche.filter(n => !n.letta).forEach(n => segnaNotificaLetta(n.id).catch(() => {})); setDbNotifiche(prev => prev.map(n => ({ ...n, letta: true }))) }

  return (
    <div className="h-[100dvh] overflow-hidden bg-[#f0f7f6] lg:bg-bolly-50 flex flex-col lg:flex-row max-w-[430px] lg:max-w-none mx-auto" style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='260' viewBox='0 0 220 260'%3E%3Cg fill='none' stroke='%23b8d5cf' stroke-width='1' stroke-linecap='round' stroke-linejoin='round'%3E%3Cg transform='translate(15,12) rotate(15,5,7)'%3E%3Cpolyline points='7,0 3,7 7,7 4,15'/%3E%3C/g%3E%3Cg transform='translate(55,5) rotate(-20,6,6)'%3E%3Crect x='0' y='1' width='13' height='10' rx='1.5'/%3E%3Cpolyline points='0,1 6.5,7 13,1'/%3E%3C/g%3E%3Cg transform='translate(110,18) rotate(25,5,8)'%3E%3Cpath d='M5 1 C5 1 0 7 0 10 C0 13 2.5 15 5 15 C7.5 15 10 13 10 10 C10 7 5 1 5 1 Z'/%3E%3C/g%3E%3Cg transform='translate(165,8) rotate(-10,6,7)'%3E%3Ccircle cx='6' cy='7' r='6.5'/%3E%3Cline x1='6' y1='7' x2='6' y2='3'/%3E%3Cline x1='6' y1='7' x2='9' y2='9'/%3E%3C/g%3E%3Cg transform='translate(200,50) rotate(30,5,7)'%3E%3Cpath d='M5 0 L0 2.5 L0 7 C0 10.5 5 13 5 13 C5 13 10 10.5 10 7 L10 2.5 Z'/%3E%3Cpolyline points='3,7 4.5,9 7,5'/%3E%3C/g%3E%3Cg transform='translate(30,52) rotate(-15,5,7)'%3E%3Cpath d='M0 7 L5 2 L10 7'/%3E%3Crect x='1.5' y='7' width='7' height='6' rx='0.5'/%3E%3Crect x='3.5' y='9' width='3' height='4'/%3E%3C/g%3E%3Cg transform='translate(82,42) rotate(40,6,7)'%3E%3Cpath d='M11 2 C9 0 6 0 4 2 C2 4 2 8 4 10 C6 12 9 12 11 10'/%3E%3Cline x1='1' y1='5' x2='8' y2='5'/%3E%3Cline x1='1' y1='8' x2='8' y2='8'/%3E%3C/g%3E%3Cg transform='translate(140,45) rotate(-35,5,7)'%3E%3Cpath d='M2 10 C2 10 1 6 1 4 C1 1.5 3 0 5 0 C7 0 9 1.5 9 4 C9 6 8 10 8 10'/%3E%3Cline x1='1.5' y1='10' x2='8.5' y2='10'/%3E%3Cpath d='M4 11 C4 12 4.5 13 5 13 C5.5 13 6 12 6 11'/%3E%3C/g%3E%3Cg transform='translate(8,100) rotate(10,5,7)'%3E%3Cpath d='M5 14 C1.5 11 0.5 8 2.5 4 C3.5 2 5 1 5 0 C5 1 7 2 7.5 4 C9.5 8 8.5 11 5 14 Z'/%3E%3Cpath d='M5 14 C3.5 12 3 10 4.5 8 C5 7.5 5.5 8 5.5 8 C6.5 10 6.5 12 5 14 Z'/%3E%3C/g%3E%3Cg transform='translate(55,95) rotate(-25,7,5)'%3E%3Crect x='0' y='0' width='14' height='10' rx='1.5'/%3E%3Cline x1='0' y1='3.5' x2='14' y2='3.5'/%3E%3Crect x='2' y='6' width='4' height='2' rx='0.5' fill='%23b8d5cf'/%3E%3C/g%3E%3Cg transform='translate(115,88) rotate(20,6,7)'%3E%3Crect x='0' y='2' width='12' height='11' rx='1.5'/%3E%3Cline x1='0' y1='5.5' x2='12' y2='5.5'/%3E%3Cline x1='3' y1='0' x2='3' y2='3.5'/%3E%3Cline x1='9' y1='0' x2='9' y2='3.5'/%3E%3Ccircle cx='4' cy='9' r='0.8' fill='%23b8d5cf'/%3E%3Ccircle cx='8' cy='9' r='0.8' fill='%23b8d5cf'/%3E%3C/g%3E%3Cg transform='translate(170,90) rotate(-40,5,8)'%3E%3Crect x='0.5' y='0' width='9' height='15' rx='2'/%3E%3Cline x1='3.5' y1='12' x2='6.5' y2='12'/%3E%3C/g%3E%3Cg transform='translate(25,150) rotate(5,6,6)'%3E%3Cpath d='M0 4 C3 0 9 0 12 4'/%3E%3Cpath d='M2 6.5 C4 3.5 8 3.5 10 6.5'/%3E%3Cpath d='M4 9 C5 7.5 7 7.5 8 9'/%3E%3Ccircle cx='6' cy='11' r='1' fill='%23b8d5cf'/%3E%3C/g%3E%3Cg transform='translate(75,148) rotate(-30,5,7)'%3E%3Crect x='0' y='0' width='11' height='14' rx='1.5'/%3E%3Cpolyline points='2,3.5 3.5,5.5 6,2.5'/%3E%3Cline x1='7' y1='4' x2='9' y2='4'/%3E%3Cpolyline points='2,8 3.5,10 6,7'/%3E%3Cline x1='7' y1='9' x2='9' y2='9'/%3E%3C/g%3E%3Cg transform='translate(130,145) rotate(35,5,6)'%3E%3Cpath d='M1 5 C1 2.5 3 0.5 5.5 0.5 L8 0.5'/%3E%3Cpolyline points='7,0 9,1.5 7,3'/%3E%3Cpath d='M10 5.5 C10 8 8 10 5.5 10 L3 10'/%3E%3Cpolyline points='4,9 2,10.5 4,12'/%3E%3C/g%3E%3Cg transform='translate(180,142) rotate(-8,6,7)'%3E%3Ccircle cx='4.5' cy='5.5' r='4.5'/%3E%3Ccircle cx='7.5' cy='8.5' r='4.5'/%3E%3Cline x1='7' y1='7' x2='7' y2='10.5'/%3E%3Cline x1='5.5' y1='8.5' x2='8.5' y2='8.5'/%3E%3C/g%3E%3Cg transform='translate(45,198) rotate(22,5,7)'%3E%3Cellipse cx='5' cy='8' rx='5' ry='4.5'/%3E%3Crect x='3' y='2.5' width='4' height='2' rx='0.5'/%3E%3Cline x1='8' y1='11' x2='9' y2='14'/%3E%3Cline x1='2' y1='11' x2='1' y2='14'/%3E%3C/g%3E%3Cg transform='translate(105,200) rotate(-18,5,8)'%3E%3Crect x='0' y='1' width='11' height='14' rx='1.5'/%3E%3Cline x1='3' y1='5' x2='8' y2='5'/%3E%3Cline x1='3' y1='8' x2='8' y2='8'/%3E%3Cline x1='3' y1='11' x2='6' y2='11'/%3E%3C/g%3E%3Cg transform='translate(160,200) rotate(12,5,7)'%3E%3Crect x='1' y='6' width='9' height='7' rx='1'/%3E%3Cpath d='M3 6 L3 3.5 C3 1.5 4 0 5.5 0 C7 0 8 1.5 8 3.5 L8 6'/%3E%3Ccircle cx='5.5' cy='9.5' r='1' fill='%23b8d5cf'/%3E%3C/g%3E%3Cg transform='translate(3,240) rotate(-5,6,7)'%3E%3Cline x1='0' y1='14' x2='12' y2='14'/%3E%3Cline x1='0' y1='0' x2='0' y2='14'/%3E%3Crect x='2' y='8' width='2.5' height='6' fill='%23b8d5cf'/%3E%3Crect x='5.5' y='4' width='2.5' height='10' fill='%23b8d5cf'/%3E%3Crect x='9' y='1.5' width='2.5' height='12.5' fill='%23b8d5cf'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E\")", backgroundRepeat: 'repeat', backgroundSize: '220px 260px' }}>
      <MenuComputer screen={screen} onVai={setScreen} onInbox={apriInbox} onNotifiche={apriNotifiche} nuoveBollette={showBadgeInbox} notifiche={notificheCount} />
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pt-6 pb-6 safe-top">
        <div className={`contents lg:block lg:mx-auto lg:pt-6 ${LARGHEZZA_COMPUTER[screen] || 'lg:max-w-[430px]'}`}>{renderScreen()}</div>
      </div>

      {/* Paywall overlay */}
      {showPaywall && !pianoInfo.isPremium && <ModalePaywall onClose={() => setShowPaywall(false)} pianoInfo={pianoInfo} />}

      {/* Toast per PDF condiviso da altre app */}
      {sharedPdfStatus && (
        <div className="fixed top-6 left-4 right-4 z-50" style={{ maxWidth: 398, margin: '0 auto' }}>
          <div className={`rounded-2xl shadow-lg p-4 flex items-center gap-3 ${sharedPdfStatus === 'success' ? 'bg-green-50 border border-green-200' : sharedPdfStatus === 'error' ? 'bg-red-50 border border-red-200' : sharedPdfStatus === 'duplicate' ? 'bg-amber-50 border border-amber-200' : 'bg-white border border-bolly-200'}`} role="status">
            {sharedPdfStatus === 'uploading' && <><Loader2 size={20} className="animate-spin text-bolly-500" /><p className="text-sm font-medium text-gray-900">Caricamento bolletta...</p></>}
            {sharedPdfStatus === 'processing' && <><Loader2 size={20} className="animate-spin text-bolly-500" /><p className="text-sm font-medium text-gray-900">Elaborazione AI in corso...</p></>}
            {sharedPdfStatus === 'success' && <><Check size={20} className="text-green-600" /><p className="text-sm font-medium text-gray-900">Bolletta elaborata con successo!</p></>}
            {sharedPdfStatus === 'error' && <><AlertTriangle size={20} className="text-red-600" /><p className="text-sm font-medium text-gray-900">{sharedPdfError || 'Errore nell\'elaborazione'}</p></>}
            {sharedPdfStatus === 'duplicate' && <><AlertTriangle size={20} className="text-amber-600" aria-hidden="true" /><p className="text-sm font-medium text-gray-900">Questa bolletta c'era già: stesso importo e stessa scadenza, non l'abbiamo aggiunta di nuovo.</p></>}
          </div>
        </div>
      )}
      <div className="lg:hidden bg-white border-t border-gray-200 safe-bottom" style={{ flexShrink: 0 }}>
        <div className="flex items-end justify-around px-6 py-2">
          <button onClick={() => setScreen('dashboard')} className={`flex flex-col items-center gap-1 py-2 px-3 ${screen === 'dashboard' ? 'text-bolly-500' : 'text-gray-400'}`}>
            <Home size={22} /><span className="text-xs font-medium">Home</span>
          </button>
          <button onClick={() => setScreen('calendario')} className={`flex flex-col items-center gap-1 py-2 px-3 ${screen === 'calendario' ? 'text-bolly-500' : 'text-gray-400'}`}>
            <CalendarDays size={22} /><span className="text-xs font-medium">Calendario</span>
          </button>
          <button onClick={() => setScreen('aggiungi')} className="flex flex-col items-center gap-1 py-2 px-3">
            <div className="w-11 h-11 bg-bolly-500 rounded-full flex items-center justify-center shadow-lg"><Plus size={24} className="text-white" /></div>
            <span className="text-xs font-medium text-bolly-500">Aggiungi</span>
          </button>
          <button onClick={apriInbox} className={`flex flex-col items-center gap-1 py-2 px-3 relative ${screen === 'bollette' ? 'text-bolly-500' : 'text-gray-400'}`}>
            <Inbox size={22} />
            {showBadgeInbox && <span className="absolute -top-0.5 right-1 w-2.5 h-2.5 bg-bolly-500 rounded-full" />}
            <span className="text-xs font-medium">Inbox</span>
          </button>
          <button onClick={apriNotifiche} className={`flex flex-col items-center gap-1 py-2 px-3 relative ${screen === 'notifiche' ? 'text-bolly-500' : 'text-gray-400'}`}>
            <Bell size={22} />
            {showBadgeNotifiche && <span className="absolute -top-0.5 right-1 w-5 h-5 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">{notificheCount}</span>}
            <span className="text-xs font-medium">Notifiche</span>
          </button>
        </div>
      </div>
    </div>
  )
  }

  // Un SOLO return: l'overlay video sta sempre in prima posizione (stabile) e
  // sotto cambia solo lo schermo. Il VideoSplash non viene mai rimontato.
  return <>{videoSplashOverlay}{renderRoot()}</>
}
