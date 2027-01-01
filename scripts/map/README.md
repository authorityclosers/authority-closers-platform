# The map's own shapes and places

What the map draws and reads without asking anybody. Run by hand when a source changes; the
results are in the repository.

| Result                                                                           | Made by           | From                                                                                                                                                                                                                                                                                   | Terms                                      |
| -------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `apps/sales-xray-web/app/map/data/states.json`, `outline.json`, `districts.json` | `build_shapes.sh` | Survey of India, Administrative Boundary Database ([onlinemaps.surveyofindia.gov.in](https://onlinemaps.surveyofindia.gov.in)), as line-by-line GeoJSON from [ramSeraph/indian_admin_boundaries](https://github.com/ramSeraph/indian_admin_boundaries) (`SOI_States`, `SOI_Districts`) | CC0 1.0; name the Survey of India          |
| `…/world.json`, `names.json`                                                     | `build_shapes.sh` | [Natural Earth](https://www.naturalearthdata.com) 1:10m countries, India's point of view (`ne_10m_admin_0_countries_ind`)                                                                                                                                                              | public domain                              |
| `packages/python/ac_platform/lead_desk/lead_map/places.tsv`                      | `build_places.py` | [GeoNames](https://www.geonames.org) `cities1000`, `admin1CodesASCII`, postal codes `IN`; neighbourhoods from OpenStreetMap by the query below                                                                                                                                         | GeoNames CC BY 4.0; OpenStreetMap ODbL 1.0 |
| people in `apps/sales-xray-web/app/map/map-facts.ts`                             | by hand           | Census of India 2011, in today's states                                                                                                                                                                                                                                                | public figures                             |

Streets, water and buildings come from [OpenFreeMap](https://openfreemap.org) while the map is
open (OpenMapTiles schema, OpenStreetMap data; free, no key, commercial use allowed). The
credit stands on the map: `OpenFreeMap © OpenMapTiles Data from OpenStreetMap`.

## The border

India's outer border is the Survey of India's, and nobody else's. The tiles' own border lines
and the names of countries and states in them are never drawn (`app/map/map-style.ts`), so no
other view of the border can show at any zoom. After the shapes are built the cleaned states
measure 3,284,982 km² (official: 3,287,263 km²), Jammu and Kashmir with Ladakh 223,407 km².
`app/map/map-border.test.ts` holds the shapes to it.

## Neighbourhoods of India (Overpass)

```
[out:csv(::lat,::lon,"name","name:en","place","population";false;"|")][timeout:280];
area["ISO3166-1"="IN"][admin_level=2]->.a;
node(area.a)["place"~"^(suburb|quarter|neighbourhood)$"]["name"];
out;
```
