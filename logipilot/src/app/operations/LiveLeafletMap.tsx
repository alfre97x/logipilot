"use client";

import React, { useEffect, useMemo } from "react";
import "leaflet/dist/leaflet.css";
import { MapContainer, TileLayer, Polyline, CircleMarker, useMap } from "react-leaflet";
import { latLngBounds, type LatLngTuple } from "leaflet";

type LineString = { type: "LineString"; coordinates: [number, number][] };
type MultiLineString = { type: "MultiLineString"; coordinates: [number, number][][] };
type LineGeometry = LineString | MultiLineString;
type Position = { lat: number; lon: number; source: string };

function FitToBounds({
  line,
  pos,
}: {
  line?: LineGeometry;
  pos?: Position | null;
}) {
  const map = useMap();
  useEffect(() => {
    const all: LatLngTuple[] = [];
    if (line) {
      if (line.type === "LineString") {
        for (const [lon, lat] of line.coordinates) all.push([lat, lon] as LatLngTuple);
      } else if (line.type === "MultiLineString") {
        for (const seg of line.coordinates) {
          for (const [lon, lat] of seg) all.push([lat, lon] as LatLngTuple);
        }
      }
    }
    if (pos?.lat != null && pos?.lon != null) {
      all.push([pos.lat, pos.lon] as LatLngTuple);
    }
    if (all.length) {
      try {
        map.fitBounds(latLngBounds(all), { padding: [20, 20] });
      } catch {}
    }
  }, [map, line, pos]);
  return null;
}

export default function LiveLeafletMap({
  geometry,
  position,
}: {
  geometry?: LineGeometry;
  position?: Position | null;
}) {
  const polylines = useMemo<LatLngTuple[][]>(() => {
    if (!geometry) return [];
    if (geometry.type === "LineString") {
      return [geometry.coordinates.map(([lon, lat]) => [lat, lon] as LatLngTuple)];
    }
    return geometry.coordinates.map((seg) => seg.map(([lon, lat]) => [lat, lon] as LatLngTuple));
  }, [geometry]);

  return (
    <MapContainer
      center={[0, 0]}
      zoom={2}
      scrollWheelZoom={true}
      style={{ width: "100%", height: "100%", borderRadius: 8 }}
      preferCanvas={true}
    >
      <TileLayer
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />
      {polylines.length > 0 &&
        polylines.map((seg, i) => (
          <Polyline key={i} positions={seg} pathOptions={{ color: "#60a5fa", weight: 3 }} />
        ))}
      {position && (
        <CircleMarker
          center={[position.lat, position.lon]}
          radius={6}
          pathOptions={{
            color: "#ffffff",
            weight: 1,
            fillColor: position.source === "ais" ? "#f59e0b" : "#22d3ee",
            fillOpacity: 1,
          }}
        />
      )}
      <FitToBounds line={geometry} pos={position} />
    </MapContainer>
  );
}
