package com.garita.nativefield

import android.annotation.SuppressLint
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Última posición de cada proveedor (satélite y red), solo en memoria. `start` la mantiene al día
 * mientras la pantalla de escaneo está abierta; quien llama verifica antes el permiso.
 */
@SuppressLint("MissingPermission")
internal class LocationSource(private val manager: LocationManager) {
  /** `at`: reloj monótono, para que cambiar la hora del celular no rejuvenezca una posición. */
  private class Fix(val location: Location, val at: Long)

  private val recent = ConcurrentHashMap<String, Fix>()
  private var tracker: LocationListener? = null

  @Synchronized
  fun start() {
    if (tracker != null) return
    val listener = listener { }
    tracker = listener
    try {
      // Con la ubicación apagada no queda nada registrado: la próxima llamada vuelve a intentar.
      if (!request(listener, 1000L)) tracker = null
    } catch (error: Exception) {
      stop()
      throw error
    }
  }

  @Synchronized
  fun stop() {
    tracker?.let { remove(it) }
    tracker = null
  }

  private fun remove(listener: LocationListener) {
    try {
      manager.removeUpdates(listener)
    } catch (_: SecurityException) {
      // Permiso revocado: el sistema ya no entrega posiciones.
    }
  }

  /** Entrega una sola posición: ya mismo si hay una buena reciente; si no, la mejor al vencer el plazo. */
  fun current(timeoutMs: Long, onFix: (Location) -> Unit, onFail: (code: String, message: String) -> Unit) {
    // Con la ubicación apagada no vale ni la última posición guardada.
    if (enabledProviders().isEmpty()) {
      recent.clear()
      return onFail("LOCATION_UNAVAILABLE", "Servicios de ubicación apagados")
    }
    best()?.takeIf { isGood(it) }?.let { return onFix(it) }
    val handler = Handler(Looper.getMainLooper())
    val settled = AtomicBoolean(false)
    lateinit var listener: LocationListener
    lateinit var timeout: Runnable
    fun settle(action: () -> Unit) {
      if (!settled.compareAndSet(false, true)) return
      handler.removeCallbacks(timeout)
      remove(listener)
      action()
    }
    listener = listener { location -> if (isGood(location)) settle { onFix(best() ?: location) } }
    timeout = Runnable {
      settle { best()?.let(onFix) ?: onFail("LOCATION_TIMEOUT", "Tiempo de espera agotado") }
    }
    handler.postDelayed(timeout, timeoutMs)
    try {
      if (!request(listener, 0L)) settle { onFail("LOCATION_UNAVAILABLE", "Servicios de ubicación apagados") }
    } catch (error: SecurityException) {
      settle { onFail("PERMISSION_DENIED", "Se requiere permiso de ubicación precisa") }
    } catch (error: IllegalArgumentException) {
      settle { onFail("LOCATION_UNAVAILABLE", "Proveedor de ubicación no disponible") }
    }
  }

  private fun enabledProviders() = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
    .filter { manager.isProviderEnabled(it) }

  private fun request(listener: LocationListener, intervalMs: Long): Boolean {
    val providers = enabledProviders()
    for (provider in providers) manager.requestLocationUpdates(provider, intervalMs, 0f, listener, Looper.getMainLooper())
    return providers.isNotEmpty()
  }

  private fun listener(onLocation: (Location) -> Unit) = object : LocationListener {
    override fun onLocationChanged(location: Location) {
      val now = SystemClock.elapsedRealtime()
      // Una app de GPS falso puede inventar también la antigüedad: para detectarla vale cuándo llegó.
      val at = if (isMock(location)) now else location.elapsedRealtimeNanos / 1_000_000
      if (now - at > MAX_AGE_MS || !location.hasAccuracy()) return
      recent[location.provider ?: return] = Fix(location, at)
      onLocation(location)
    }

    @Deprecated("Required by LocationListener")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit

    override fun onProviderEnabled(provider: String) = Unit
    override fun onProviderDisabled(provider: String) = Unit
  }

  /** Una posición simulada gana siempre: la de red, real, no debe tapar un GPS falso. */
  private fun best(): Location? {
    val now = SystemClock.elapsedRealtime()
    val fresh = recent.values.filter { now - it.at <= MAX_AGE_MS }
    val mock = fresh.firstOrNull { isMock(it.location) }
    // Cada segundo de antigüedad resta como 2 m de precisión: en ese tiempo el vigilador caminó.
    return (mock ?: fresh.minByOrNull { it.location.accuracy + (now - it.at) / 1000f * 2f })?.location
  }

  /** La de red no corta la espera: da tiempo a que aparezca el satélite, o un GPS falso. */
  private fun isGood(location: Location) =
    isMock(location) || (location.provider == LocationManager.GPS_PROVIDER && location.accuracy <= GOOD_ACCURACY_METERS)

  companion object {
    private const val MAX_AGE_MS = 15_000L
    private const val GOOD_ACCURACY_METERS = 25f

    @Suppress("DEPRECATION")
    fun isMock(location: Location): Boolean =
      if (Build.VERSION.SDK_INT >= 31) location.isMock else location.isFromMockProvider
  }
}
