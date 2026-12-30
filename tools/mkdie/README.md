# mkdie

The board uses a pre-generated SVG sprite of dice from d0 through d99. These are
the original mkdie vector assets, not a live 3D renderer. Standard dice retain
their familiar geometry; unusual sizes use evenly distributed cutting planes on
a sphere. Shapes are illustrations, not a physical fairness model.

`public/assets/mkdie.svg` contains a colorable artwork symbol and an outline symbol
for each size. The board supplies `--die-color` and renders the value and recipe
separately. Outline symbols are used for focus and replay highlights.

To regenerate the sprite from geometry, install NumPy and SciPy with Python and
run:

```sh
python tools/mkdie/build_sprite.py
```

The same script accepts the original mkdie SVG preview HTML as an optional
argument, to package its existing vector assets without recalculating geometry.
The generator is a development utility; the browser has no Python or geometry
dependencies. No assets are fetched from Google Drive at runtime.
