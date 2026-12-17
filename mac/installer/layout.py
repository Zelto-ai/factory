# dmgbuild writes Finder metadata directly, even on a headless CI runner.
files = ["build/Factory.app"]
symlinks = {"Applications": "/Applications"}
icon = "build/Factory.app/Contents/Resources/Factory.icns"
background = "build/installer.tiff"
window_rect = ((180, 160), (620, 360))
icon_locations = {"Factory.app": (146, 212), "Applications": (474, 212)}
icon_size = 112
text_size = 14
