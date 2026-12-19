import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Crosshair, Globe, Layers, Navigation } from "lucide-react";
import { humanizePaymentStatus } from "../lib/format";
import type { DeliveryRouteItem, LocationItem } from "../types";

interface DeliveryMapProps {
  locations: LocationItem[];
  routes: DeliveryRouteItem[];
  activeRoute: DeliveryRouteItem | null;
  onSelectRoute?: (routeId: number) => void;
}

type MapLayerKey = "street" | "light" | "satellite";

const TILE_LAYERS: Record<MapLayerKey, { label: string; url: string; attribution: string; maxZoom: number }> = {
  street: {
    label: "Street",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  },
  light: {
    label: "Clean",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  },
  satellite: {
    label: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
    maxZoom: 18,
  },
};

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function createHubIcon(district: string, isActive: boolean): L.DivIcon {
  const ring = isActive ? "0 0 0 5px rgba(22,101,52,0.22)" : "0 0 0 3px rgba(22,101,52,0.14)";
  const size = isActive ? 22 : 18;
  return L.divIcon({
    className: "gramik-hub-icon",
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
    html: `<div style="position:relative;display:flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:9999px;background:#166534;border:2.5px solid #ffffff;box-shadow:${ring},0 2px 6px rgba(15,23,42,0.25);">
      <div style="width:${isActive ? 6 : 5}px;height:${isActive ? 6 : 5}px;border-radius:9999px;background:#ecfdf5;"></div>
      <div style="position:absolute;top:${size + 3}px;left:50%;transform:translateX(-50%);white-space:nowrap;background:rgba(255,255,255,0.95);color:#0f172a;border:1px solid ${isActive ? "#166534" : "#cbd5e1"};border-radius:6px;padding:1px 6px;font-size:10.5px;font-weight:${isActive ? "700" : "600"};box-shadow:0 1px 4px rgba(15,23,42,0.10);pointer-events:none;">${esc(district)}</div>
    </div>`,
  });
}

function createStopIcon(sequence: number, isActiveRoute: boolean): L.DivIcon {
  if (!isActiveRoute) {
    return L.divIcon({
      className: "gramik-stop-muted-icon",
      iconSize: [12, 12],
      iconAnchor: [6, 6],
      popupAnchor: [0, -6],
      html: `<div style="width:12px;height:12px;border-radius:9999px;background:#64748b;border:2px solid #ffffff;box-shadow:0 1px 4px rgba(15,23,42,0.25);opacity:0.85;"></div>`,
    });
  }
  return L.divIcon({
    className: "gramik-stop-icon",
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -13],
    html: `<div style="display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:9999px;background:#d97706;color:#ffffff;font-size:11.5px;font-weight:700;border:2.5px solid #ffffff;box-shadow:0 0 0 3px rgba(217,119,6,0.22),0 2px 8px rgba(15,23,42,0.28);">${sequence}</div>`,
  });
}

export function DeliveryMap({ locations, routes, activeRoute, onSelectRoute }: DeliveryMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const overlaysRef = useRef<L.LayerGroup | null>(null);
  const hasAutoFitRef = useRef(false);

  const [layerKey, setLayerKey] = useState<MapLayerKey>("street");
  const [tileWarning, setTileWarning] = useState(false);
  const [roadRoute, setRoadRoute] = useState<{
    routeId: number;
    coords: Array<[number, number]>;
    distanceKm: number;
    durationMin: number;
    mode: "osrm" | "direct";
  } | null>(null);

  const hubBounds = useMemo(() => {
    if (locations.length === 0) return L.latLngBounds([[26.75, 80.0], [27.65, 81.3]]);
    return L.latLngBounds(locations.map((l) => [l.lat, l.lng] as [number, number]));
  }, [locations]);

  const activeRouteBounds = useMemo(() => {
    if (!activeRoute?.dark_store) return null;
    const pts: Array<[number, number]> = [[activeRoute.dark_store.lat, activeRoute.dark_store.lng]];
    for (const s of activeRoute.stops) {
      pts.push([s.lat, s.lng]);
    }
    if (pts.length < 2) return null;
    return L.latLngBounds(pts);
  }, [activeRoute]);

  const fitAllHubs = () => {
    mapRef.current?.fitBounds(hubBounds, {
      paddingTopLeft: [52, 64],
      paddingBottomRight: [52, 42],
      maxZoom: 11,
    });
  };

  const fitActiveRoute = () => {
    if (!mapRef.current) return;
    if (activeRouteBounds) {
      mapRef.current.fitBounds(activeRouteBounds, { padding: [64, 64], maxZoom: 13 });
    } else if (activeRoute?.dark_store) {
      mapRef.current.setView([activeRoute.dark_store.lat, activeRoute.dark_store.lng], 12);
    } else {
      fitAllHubs();
    }
  };

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [27.05, 80.85],
      zoom: 9,
      zoomControl: true,
      scrollWheelZoom: true,
    });

    const overlays = L.layerGroup().addTo(map);
    mapRef.current = map;
    overlaysRef.current = overlays;

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      overlaysRef.current = null;
    };
  }, []);

  // Switch tile layer cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    const spec = TILE_LAYERS[layerKey];
    let errorCount = 0;
    setTileWarning(false);

    const tile = L.tileLayer(spec.url, {
      attribution: spec.attribution,
      maxZoom: spec.maxZoom,
      crossOrigin: true,
    });
    tile.on("tileerror", () => {
      errorCount += 1;
      if (errorCount >= 4) setTileWarning(true);
    });
    tile.on("tileload", () => {
      setTileWarning(false);
    });
    tile.addTo(map);
    tileLayerRef.current = tile;
  }, [layerKey]);

  // Fetch real driving road geometry from OSRM public API (with clean Haversine fallback)
  useEffect(() => {
    if (!activeRoute?.dark_store || activeRoute.stops.length === 0) {
      setRoadRoute(null);
      return;
    }

    const store = activeRoute.dark_store;
    const directCoords: Array<[number, number]> = [
      [store.lat, store.lng],
      ...activeRoute.stops.map((s) => [s.lat, s.lng] as [number, number]),
    ];

    const coordParam = [
      `${store.lng},${store.lat}`,
      ...activeRoute.stops.map((s) => `${s.lng},${s.lat}`),
    ].join(";");

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 5000);

    fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordParam}?overview=full&geometries=geojson`,
      { signal: controller.signal }
    )
      .then((res) => {
        if (!res.ok) throw new Error(`OSRM ${res.status}`);
        return res.json() as Promise<{
          routes?: Array<{
            distance: number;
            duration: number;
            geometry?: { coordinates?: Array<[number, number]> };
          }>;
        }>;
      })
      .then((data) => {
        const first = data.routes?.[0];
        const rawCoords = first?.geometry?.coordinates;
        if (!first || !rawCoords || rawCoords.length < 2) {
          throw new Error("No geometry returned");
        }
        setRoadRoute({
          routeId: activeRoute.id,
          coords: rawCoords.map(([lng, lat]) => [lat, lng]),
          distanceKm: Number((first.distance / 1000).toFixed(2)),
          durationMin: Math.max(1, Math.round(first.duration / 60)),
          mode: "osrm",
        });
      })
      .catch(() => {
        setRoadRoute({
          routeId: activeRoute.id,
          coords: directCoords,
          distanceKm: activeRoute.total_distance_km,
          durationMin: Math.max(10, Math.round((activeRoute.total_distance_km / 28) * 60)),
          mode: "direct",
        });
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
      });

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [activeRoute?.id, activeRoute?.stops.length, activeRoute?.total_distance_km]);

  // Render hubs, other stops, selected route line, and numbered stop markers
  useEffect(() => {
    const map = mapRef.current;
    const overlays = overlaysRef.current;
    if (!map || !overlays) return;

    overlays.clearLayers();

    // Subtle reference lines connecting other UP hubs
    for (let i = 0; i < locations.length; i += 1) {
      for (let j = i + 1; j < locations.length; j += 1) {
        L.polyline(
          [
            [locations[i].lat, locations[i].lng],
            [locations[j].lat, locations[j].lng],
          ],
          {
            color: layerKey === "satellite" ? "#e2e8f0" : "#94a3b8",
            weight: 1,
            opacity: layerKey === "satellite" ? 0.3 : 0.35,
            dashArray: "4 6",
            interactive: false,
          }
        ).addTo(overlays);
      }
    }

    // Stops belonging to non-selected routes (muted gray dots)
    for (const rt of routes) {
      if (activeRoute && rt.id === activeRoute.id) continue;
      for (const st of rt.stops) {
        const marker = L.marker([st.lat, st.lng], {
          icon: createStopIcon(st.stop_sequence, false),
          zIndexOffset: 50,
        }).bindPopup(
          `<div style="font-size:11.5px;min-width:170px">
            <div style="font-weight:700;color:#0f172a">${esc(st.shop_name)}</div>
            <div style="color:#475569;margin-top:2px">Route ${esc(rt.route_code)} · Stop #${st.stop_sequence}</div>
            <div style="color:#64748b;margin-top:2px">${esc(st.district)} · PIN ${esc(st.pin_code)}</div>
          </div>`
        );
        if (onSelectRoute) {
          marker.on("click", () => onSelectRoute(rt.id));
        }
        marker.addTo(overlays);
      }
    }

    // Active Route Polyline (real road path if OSRM succeeded, dashed direct fallback otherwise)
    if (activeRoute?.dark_store && activeRoute.stops.length > 0) {
      const hasMatchingRoad = roadRoute && roadRoute.routeId === activeRoute.id;
      const lineCoords: Array<[number, number]> = hasMatchingRoad
        ? roadRoute.coords
        : [
            [activeRoute.dark_store.lat, activeRoute.dark_store.lng],
            ...activeRoute.stops.map((s) => [s.lat, s.lng] as [number, number]),
          ];
      const isOsrm = hasMatchingRoad && roadRoute.mode === "osrm";

      // White casing under line so roads stand out clearly on Street & Satellite maps
      L.polyline(lineCoords, {
        color: "#ffffff",
        weight: isOsrm ? 7 : 5,
        opacity: 0.85,
        lineCap: "round",
        lineJoin: "round",
        interactive: false,
      }).addTo(overlays);

      L.polyline(lineCoords, {
        color: "#166534",
        weight: 4,
        opacity: 0.95,
        lineCap: "round",
        lineJoin: "round",
        dashArray: isOsrm ? undefined : "7 6",
        interactive: false,
      }).addTo(overlays);

      // Numbered active stop markers
      for (const st of activeRoute.stops) {
        const pay = humanizePaymentStatus(st.payment_status);
        L.marker([st.lat, st.lng], {
          icon: createStopIcon(st.stop_sequence, true),
          zIndexOffset: 500,
        })
          .bindPopup(
            `<div style="font-size:12px;min-width:210px">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <span style="font-weight:700;color:#b45309">Stop #${st.stop_sequence}</span>
                <span style="font-family:monospace;font-size:11px;color:#475569">#${esc(st.order_number)}</span>
              </div>
              <div style="font-weight:700;color:#0f172a;margin-top:3px">${esc(st.shop_name)}</div>
              <div style="font-size:11px;color:#475569">${esc(st.district)} · PIN ${esc(st.pin_code)}</div>
              <div style="margin-top:6px;padding-top:6px;border-top:1px solid #e2e8f0;font-size:11px;color:#334155">
                <div>${esc(st.items_summary || `${st.weight_kg} kg`)}</div>
                <div style="margin-top:3px;display:flex;justify-content:space-between;gap:8px">
                  <span><strong>${st.weight_kg} kg</strong> · ${st.distance_from_prev_km} km</span>
                  <span style="font-weight:600;color:#166534">${esc(pay.label)}</span>
                </div>
                <div style="margin-top:2px;color:#64748b">ETA: ${esc(st.eta_window)}</div>
              </div>
            </div>`
          )
          .addTo(overlays);
      }
    }

    // Dark Store Hub markers
    for (const loc of locations) {
      const isActiveHub = activeRoute?.dark_store?.id === loc.id;
      const pins = loc.pin_codes.slice(0, 6).join(", ");
      L.marker([loc.lat, loc.lng], {
        icon: createHubIcon(loc.district, isActiveHub),
        zIndexOffset: isActiveHub ? 450 : 250,
      })
        .bindPopup(
          `<div style="font-size:12px;min-width:190px">
            <div style="font-weight:700;color:#166534">${esc(loc.name)}</div>
            <div style="font-size:11px;color:#475569;margin-top:2px">Code: <span style="font-family:monospace;font-weight:600">${esc(loc.dark_store_code)}</span></div>
            <div style="font-size:11px;color:#475569">${esc(loc.district)}, ${esc(loc.state)}</div>
            ${pins ? `<div style="font-size:10.5px;color:#64748b;margin-top:4px;padding-top:4px;border-top:1px solid #e2e8f0">PINs: ${esc(pins)}${loc.pin_codes.length > 6 ? "…" : ""}</div>` : ""}
            <div style="font-family:monospace;font-size:10px;color:#94a3b8;margin-top:3px">${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}</div>
          </div>`
        )
        .addTo(overlays);
    }

    // Auto-fit once data arrives (show all 4 UP hubs with comfortable padding for Sitapur label)
    if (locations.length > 0 && !hasAutoFitRef.current) {
      hasAutoFitRef.current = true;
      map.fitBounds(hubBounds, {
        paddingTopLeft: [52, 64],
        paddingBottomRight: [52, 42],
        maxZoom: 11,
      });
    }
  }, [locations, routes, activeRoute, roadRoute, layerKey, activeRouteBounds, hubBounds, onSelectRoute]);

  // Smoothly fly to newly selected route when user clicks a different route card
  const prevRouteIdRef = useRef<number | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeRoute || !hasAutoFitRef.current) return;
    if (prevRouteIdRef.current !== null && prevRouteIdRef.current !== activeRoute.id) {
      if (activeRouteBounds) {
        map.flyToBounds(activeRouteBounds, { padding: [70, 70], maxZoom: 13, duration: 0.7 });
      } else if (activeRoute.dark_store) {
        map.flyTo([activeRoute.dark_store.lat, activeRoute.dark_store.lng], 12, { duration: 0.7 });
      }
    }
    prevRouteIdRef.current = activeRoute.id;
  }, [activeRoute?.id, activeRouteBounds]);

  const currentRoadInfo = activeRoute && roadRoute?.routeId === activeRoute.id ? roadRoute : null;

  return (
    <div className="relative rounded-xl border border-slate-200 overflow-hidden bg-[#eef2ee]">
      {/* Real Interactive Leaflet Map */}
      <div
        ref={containerRef}
        className={`w-full h-[400px] ${layerKey === "light" ? "gramik-map-clean" : ""}`}
        aria-label="Uttar Pradesh dark-store delivery map"
      />

      {/* Top-Right Controls: Layer Switcher + Fit Buttons */}
      <div className="absolute top-2.5 right-2.5 z-20 flex flex-col items-end gap-1.5">
        <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur">
          <Layers className="h-3.5 w-3.5 text-slate-400 mx-1.5 hidden sm:block" />
          {(Object.keys(TILE_LAYERS) as MapLayerKey[]).map((key) => {
            const active = layerKey === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setLayerKey(key)}
                className={`rounded-md px-2 py-1 text-[10.5px] font-semibold transition ${
                  active
                    ? "bg-[#166534] text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {TILE_LAYERS[key].label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1">
          {activeRoute && (
            <button
              type="button"
              onClick={fitActiveRoute}
              title="Zoom to selected route & stops"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2 py-1 text-[10.5px] font-semibold text-slate-700 shadow-sm hover:bg-emerald-50 hover:text-[#166534] transition"
            >
              <Navigation className="h-3 w-3" /> Route
            </button>
          )}
          <button
            type="button"
            onClick={fitAllHubs}
            title="Show all 4 UP dark-store hubs"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2 py-1 text-[10.5px] font-semibold text-slate-700 shadow-sm hover:bg-slate-100 transition"
          >
            <Crosshair className="h-3 w-3" /> All Hubs
          </button>
        </div>
      </div>

      {/* Offline / Tile Warning */}
      {tileWarning && (
        <div className="absolute top-2.5 left-12 z-20 rounded-lg border border-amber-300 bg-amber-50/95 px-2.5 py-1 text-[11px] font-medium text-amber-900 shadow-sm">
          Map tiles couldn&apos;t load — showing coordinates only. Check internet or switch tile layer.
        </div>
      )}

      {/* Bottom Floating Summary Bar */}
      <div className="border-t border-slate-200 bg-white px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2">
        {activeRoute ? (
          <>
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-bold text-slate-900 truncate">
                {activeRoute.route_code} ({activeRoute.dark_store?.district})
              </span>
              {currentRoadInfo?.mode === "osrm" ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-[#166534] shrink-0">
                  <Globe className="h-2.5 w-2.5" /> Live road route
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 shrink-0">
                  Direct Haversine
                </span>
              )}
            </div>
            <div className="text-slate-600 tabular-nums">
              {activeRoute.stops.length} stop{activeRoute.stops.length === 1 ? "" : "s"} ·{" "}
              {currentRoadInfo?.mode === "osrm" ? (
                <>
                  <strong className="text-slate-900">{currentRoadInfo.distanceKm} km road</strong> (~{currentRoadInfo.durationMin} min){" "}
                  <span className="text-slate-400">({activeRoute.total_distance_km} km air)</span>
                </>
              ) : (
                <strong>{activeRoute.total_distance_km} km</strong>
              )}
            </div>
          </>
        ) : (
          <span className="text-slate-500">Showing all {locations.length} UP dark-store hubs · Click markers for PINs &amp; details</span>
        )}
      </div>
    </div>
  );
}
