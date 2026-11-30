# Michigan Simulator

A snowy, walkable 3D Ann Arbor in the browser, built from OpenStreetMap data with three.js.
Walk or bike from North Campus to the Big House, climb Burton Tower, spin the Cube, paint the Rock,
and catch Michigan vs Ohio State mid-game.

Play: https://umichsimulator.com

- `index.html`, `game.js`: the game (no build step; three.js loads from jsDelivr)
- `data.json`: buildings, roads, areas and trees, converted from OpenStreetMap
- `tools/`: scripts that turned OSM map tiles into `data.json`

Map data © OpenStreetMap contributors (ODbL). Fan project, not affiliated with the University of Michigan.
