#!/bin/bash
# Builds the map's own shapes (apps/sales-xray-web/app/map/data): the world, India's states,
# its outer line and its districts. README.md beside this says where each download comes from
# and on what terms. Needs mapshaper 0.6 (npm) and python3.12.
#
#     scripts/map/build_shapes.sh <folder with the downloads> <mapshaper>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="$HERE/../../apps/sales-xray-web/app/map/data"
cd "$1"; MS="$2"; mkdir -p "$OUT"

python3.12 -I - <<'PY'
import json
for name in ("States", "Districts"):
    shapes = [json.loads(line) for line in open(f"SOI_{name}.geojsonl")]
    for shape in shapes:
        had = shape["properties"]
        shape["properties"] = {"s": had.get("State_LGD") or 0, "d": had.get("District_C"), "n": had.get("STATE_C")}
    json.dump({"type": "FeatureCollection", "features": shapes}, open(f"{name}.json", "w"))
PY

# The Survey's states share their lines only roughly: hairline gaps are closed, nothing moves.
"$MS" -i States.json snap snap-interval=0.0003 -clean gap-fill-area=2km2 -o whole.json format=geojson force

# The world as India draws it; only far out, so coarse. India itself is drawn over it.
"$MS" ne_10m_admin_0_countries_ind.shp -simplify visvalingam weighted 7% keep-shapes \
  -filter-islands min-area=40km2 -clean -each 'c=ADM0_A3,n=NAME' -filter-fields c,n \
  -o "$OUT/world.json" format=topojson quantization=20000 force
"$MS" -i whole.json -simplify visvalingam weighted interval=450 keep-shapes \
  -filter-islands min-area=2km2 -filter-fields s,n -o "$OUT/states.json" format=topojson quantization=60000 force
# The outer line of India: the finest of all, 120 m, so it holds at a city's zoom.
"$MS" -i whole.json -dissolve -simplify visvalingam weighted interval=120 keep-shapes \
  -filter-islands min-area=0.3km2 -o "$OUT/outline.json" format=topojson quantization=400000 force
# Where that line is a border on land and not a coast: near in, only this part stays drawn.
"$MS" -i "$OUT/outline.json" -o outline.geo.json format=geojson force
"$MS" -i "$OUT/world.json" -filter 'c!="IND"' -o others.geo.json format=geojson force
python3.12 -I "$HERE/land_border.py" outline.geo.json others.geo.json border.geo.json
"$MS" -i border.geo.json -o "$OUT/border.json" format=topojson quantization=400000 force
"$MS" -i Districts.json snap snap-interval=0.0003 -clean gap-fill-area=2km2 -filter '!!d' \
  -simplify visvalingam weighted interval=700 keep-shapes -filter-fields s,d \
  -o "$OUT/districts.json" format=topojson quantization=60000 force
# For build_places.py: what lies inside India.
"$MS" -i whole.json -dissolve -simplify visvalingam weighted interval=900 keep-shapes -o india.json format=geojson force

"$MS" ne_10m_admin_0_countries_ind.shp -filter 'ADM0_A3!="ATA"' \
  -each 'x=+LABEL_X.toFixed(2),y=+LABEL_Y.toFixed(2),r=LABELRANK,n=NAME,c=ADM0_A3' \
  -filter-fields c,n,x,y,r -o countries.csv force
"$MS" -i whole.json -filter 's>0' -points inner -each 'x=+this.x.toFixed(2),y=+this.y.toFixed(2)' \
  -filter-fields s,x,y -o states.csv force
python3.12 -I - "$OUT/names.json" <<'PY'
import csv, json, sys
countries = [[r["n"], float(r["x"]), float(r["y"]), int(r["r"])] for r in csv.DictReader(open("countries.csv"))]
states = [[int(r["s"]), float(r["x"]), float(r["y"])] for r in csv.DictReader(open("states.csv"))]
json.dump({"countries": countries, "states": states}, open(sys.argv[1], "w"), ensure_ascii=False, separators=(",", ":"))
PY
