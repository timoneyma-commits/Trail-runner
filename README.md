# Every Trail

Plans the shortest route that covers every trail and path in an area you choose –
for example, running every trail in Kings Park, Perth in one outing.

**Use it online:** https://timoneyma-commits.github.io/Trail-runner/

Everything runs in your browser. Trail data comes from OpenStreetMap (free, no keys).

**Where the data comes from** (all of it is OpenStreetMap, none of it needs a key):

- *Find* reads ready-made map tiles from [OpenFreeMap](https://openfreemap.org) – quick, and rebuilt
  from OpenStreetMap about once a week. If the tiles cannot be reached it asks the Overpass trail servers instead.
- *Planning an area* asks the free Overpass trail servers (three are tried, with automatic retries when
  they are busy). If they are all out of action, areas up to about 30 km² are downloaded straight from
  OpenStreetMap's main server instead – slower, because it sends everything in the area, not just paths.
Your areas and choices are saved on your own device.

## How to use it

0. **Find** (optional) – not sure where to go? Search for a town or move the map, then press
   **Find trails in this map view**. The map shows only the dirt, gravel and grass trails (paved
   footpaths are left out), grouped into spots with their length. Pick a spot and press
   **Plan a route here** to carry on with the steps below. Tick **Only trails confirmed as unsealed**
   to hide paths whose surface nobody has recorded.
1. **Area** – search for a place and pick a match, or draw your own boundary.
2. **Review** – tap trails to leave them out or put them back; tick/untick whole types or surfaces.
   Left-out trails stay available as links.
3. **Route** – tap the map to set your start (and a different finish if you like), enter your pace,
   then either
   - **Cover every trail** – press **Calculate shortest route**; or
   - **Run a set distance** – type how far (say 10 km) and press **Make my 10 km route**. The route
     stays on the trails you kept in Review. "Off the trails" decides whether it may use roads and
     removed paths: *short hops only* (the default), *never*, or *whenever handy*.

   Play or scrub the animation, read the turn-by-turn list,
   and download a GPX file for your watch, Strava or Garmin.

## Run it on your own computer

You need [Node.js](https://nodejs.org) (the "LTS" version). In a terminal opened in this folder:

```
npm install      # once – downloads the building blocks
npm run dev      # starts the app; open the address it prints (http://localhost:5173)
```

Other commands:

```
npm test         # runs the automatic checks (solver, graph building, GPX, Kings Park end-to-end)
npm run build    # makes the "dist" folder, ready for any static web host
npx vite-node scripts/kings-park-check.mts   # prints the Kings Park numbers
```

Every push to the `main` branch is tested and published to GitHub Pages automatically
(see `.github/workflows/pages.yml`).

## Choices the app makes

- **Junctions** are OpenStreetMap points shared by two or more walkable ways. Paths that only cross
  on the map (bridges, underpasses) are not joined.
- **Length** is measured along every bend of the path, not straight between junctions.
- **Trails crossing the boundary** are cut at the boundary. Only the inside part must be covered;
  the outside part is kept for 150 m as an optional link.
- **Roads** are never required – they are only used as links, and you can switch them off.
  Motorways and trunk roads are left out, as is anything tagged private / no access.
- **Roadside footways and road crossings** start unticked; tick them in Review if you want them.
- **Dead ends** are walked out and back.
- **Find trails** searches up to 64 map tiles at a time (a city at coarse detail, or a few suburbs at
  full detail). It counts a path as a trail when OpenStreetMap records an unsealed surface, or when it
  is a path, track or bridleway with no surface recorded (drawn dashed). Trails within about 80–160 m
  of each other form one spot; spots are named after the smallest park or reserve that holds them.
  An area opened from Find starts with paved paths switched off.

## How a set-distance route is worked out

Two kinds of route are tried, and the one closest to your distance with the least repeated or
off-trail ground wins (anything within 3% counts as on target):

1. **Loops** – out to one or two turning points and home a different way. Ground already used
   costs four times as much, and off-trail links three times ("short hops only"), so the loop
   avoids both where it can.
2. **Nearest trails, all covered** – when no tidy loop is long enough (a long run in a small park),
   the trails nearest your start are covered with the every-trail method below, adding trails until
   the distance is right.

It is a good route, not a provably best one. Move the start to get a different one.

## How the route is worked out

This is the Chinese Postman Problem (Rural Postman when some paths are optional).

1. If the included trails form separate groups, the groups are joined by the shortest links
   (minimum spanning tree – a heuristic).
2. Junctions with an odd number of trail ends are paired up at the lowest total cost
   (minimum-weight perfect matching, Edmonds' blossom algorithm – exact).
3. The route is traced as an Eulerian circuit.

When all included trails join up, the result is provably the shortest. Otherwise the app says it is
a heuristic and shows the most it could be over the best possible route. Every route is checked
after solving: all included segments present, one continuous line.

## Credits

Map data © OpenStreetMap contributors (ODbL). Place search by Nominatim, trail data via the
Overpass API. Map display by Leaflet. Matching code adapted from the MIT-licensed
`edmonds-blossom` (a port of Joris van Rantwijk's mwmatching).
