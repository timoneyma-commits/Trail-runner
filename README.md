# Every Trail

Plans the shortest route that covers every trail and path in an area you choose –
for example, running every trail in Kings Park, Perth in one outing.

**Use it online:** https://timoneyma-commits.github.io/Trail-runner/

Everything runs in your browser. Trail data comes from OpenStreetMap (free, no keys).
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
   press **Calculate shortest route**. Play or scrub the animation, read the turn-by-turn list,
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
- **Find trails** counts a path as a trail when OpenStreetMap records an unsealed surface, or when it
  is a path, track or bridleway with no surface recorded (drawn dashed). Trails within about 80–160 m
  of each other form one spot; spots are named after the smallest park or reserve that holds them.
  An area opened from Find starts with paved paths switched off.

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
