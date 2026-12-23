extends Node
## Frames per second without vsync, plus the GDScript and GPU share of a frame.

func _ready() -> void:
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	var demo: Node = load("res://demo.tscn").instantiate()
	add_child(demo)
	var stage: HeavenloomScene = demo.stage
	Input.action_press("ui_right")
	for case in [["Library", 12.0], ["Library", 16.0], ["Library", 22.0], ["Night market", 12.0], ["Night market", 22.0], ["Street", 12.0], ["Street", 22.0]]:
		while demo.place_button.text != case[0]:
			demo._next_place()
		var hour: float = case[1]
		demo.slider.value = hour
		var views: Array = [get_viewport(), stage._albedo, stage._shadows, stage._mask, stage._casters]
		for view: Viewport in [stage._opening_view, stage._relief]:
			if view:
				views.append(view)
		for view: Viewport in views:
			RenderingServer.viewport_set_measure_render_time(view.get_viewport_rid(), true)
		for i in 200:
			await get_tree().process_frame
		var start := Time.get_ticks_usec()
		var gpu := 0.0
		for i in 1500:
			await get_tree().process_frame
			for view: Viewport in views:
				gpu += RenderingServer.viewport_get_measured_render_time_gpu(view.get_viewport_rid())
		var total := (Time.get_ticks_usec() - start) / 1500.0 / 1000.0
		start = Time.get_ticks_usec()
		for i in 500:
			stage.refresh()
		print(case[0], " %02d:00  %.2f ms a frame (%d FPS), scripts %.2f ms, GPU %.2f ms, window %s" % [hour, total, 1000.0 / total,
				(Time.get_ticks_usec() - start) / 500.0 / 1000.0, gpu / 1500.0, get_window().size])
	get_tree().quit()
