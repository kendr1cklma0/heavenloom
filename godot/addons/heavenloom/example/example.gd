extends Node2D
## A whole day in 24 seconds.

@onready var stage: HeavenloomScene = $Stage


func _process(delta: float) -> void:
	stage.hour = fposmod(stage.hour + delta, 24.0)
