import { useEffect, useState } from "react"
import { Save, Loader2, Clock } from "lucide-react"
import { Button } from "@food/components/ui/button"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

const MIN_MINUTES = 1
const MAX_MINUTES = 120

export default function OrderSettings() {
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [minutes, setMinutes] = useState("")

  const applySettings = (s) => {
    setEnabled(Boolean(s.autoCancelEnabled))
    setMinutes(String(s.autoCancelMinutes ?? ""))
  }

  const fetchSettings = async () => {
    try {
      setLoading(true)
      setLoadFailed(false)
      const res = await adminAPI.getOrderSettings()
      const s = res?.data?.data?.orderSettings
      if (!s) throw new Error("Order settings missing")
      applySettings(s)
    } catch {
      setLoadFailed(true)
      toast.error("Failed to load order settings")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchSettings()
  }, [])

  const minutesNumber = Number(minutes)
  const minutesValid =
    minutes !== "" &&
    Number.isInteger(minutesNumber) &&
    minutesNumber >= MIN_MINUTES &&
    minutesNumber <= MAX_MINUTES

  const handleSave = async () => {
    if (!minutesValid) {
      toast.error(`Enter a time from ${MIN_MINUTES} to ${MAX_MINUTES} minutes`)
      return
    }
    try {
      setSaving(true)
      const res = await adminAPI.updateOrderSettings({
        autoCancelEnabled: enabled,
        autoCancelMinutes: minutesNumber,
      })
      const saved = res?.data?.data?.orderSettings
      if (saved) applySettings(saved)
      toast.success("Order settings saved successfully")
    } catch (e) {
      toast.error(e?.response?.data?.message || "Failed to save order settings")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-orange-400 to-orange-600 flex items-center justify-center">
            <Clock className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">Order Settings</h1>
        </div>
        <p className="text-sm text-slate-600">
          Choose what happens when a restaurant does not accept or reject an order.
        </p>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Auto-cancel unanswered orders</h2>
            <p className="text-sm text-slate-500 mt-1">
              The customer is notified, and online or wallet payments are refunded automatically.
            </p>
          </div>
          <Button
            onClick={handleSave}
            disabled={saving || loading || loadFailed}
            className="bg-orange-600 hover:bg-orange-700 text-white flex items-center gap-2"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {saving ? "Saving..." : "Save Settings"}
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-6 h-6 animate-spin text-orange-600" />
          </div>
        ) : loadFailed ? (
          <div className="py-8 text-center">
            <p className="text-sm text-slate-600 mb-3">Order settings could not be loaded.</p>
            <Button onClick={fetchSettings} variant="outline">Try again</Button>
          </div>
        ) : (
          <div className="max-w-md space-y-5">
            <label className="flex items-center justify-between gap-4 border border-slate-200 rounded-xl p-4 cursor-pointer">
              <span className="font-semibold text-slate-900">Auto-cancel</span>
              <span className="flex items-center gap-2 text-sm text-slate-600">
                {enabled ? "On" : "Off"}
                <input
                  type="checkbox"
                  role="switch"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="w-5 h-5 accent-orange-600"
                />
              </span>
            </label>

            <div>
              <label htmlFor="auto-cancel-minutes" className="block text-sm font-medium text-slate-700 mb-1">
                Cancel after (minutes)
              </label>
              <input
                id="auto-cancel-minutes"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value.replace(/\D/g, "").slice(0, 3))}
                disabled={!enabled}
                inputMode="numeric"
                className="w-full border border-slate-200 rounded-lg px-3 py-2 disabled:bg-slate-100 disabled:text-slate-400"
                placeholder="e.g. 5"
              />
              <p className={`text-xs mt-1 ${minutesValid ? "text-slate-500" : "text-red-600"}`}>
                Enter {MIN_MINUTES} to {MAX_MINUTES} minutes. A new time applies to new orders only.
              </p>
            </div>

            {!enabled && (
              <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
                When this is off, unanswered orders stay pending until someone acts on them.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
