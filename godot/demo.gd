extends Node2D
## A small game on top of a Heavenloom scene: Godot moves the body, Heavenloom
## draws and lights the hero where the body is.

const SPEED := 90.0
const JUMP := 190.0
const GRAVITY := 520.0
const PLACES := {
	"Library": "res://scenes/library/scene.json",
	"Night market": "res://scenes/market/scene.json",
	"Street": "res://addons/heavenloom/example/scene.json",
}

@onready var stage: HeavenloomScene = $Stage
@onready var body: CharacterBody2D = $Stage/Body
@onready var place_button: Button = $Interface/Place
@onready var slider: HSlider = $Interface/Hour
@onready var clock: Label = $Interface/Clock

var floor_y := 0.0
var flip := false


func _ready() -> void:
	place_button.pressed.connect(_next_place)
	_enter(PLACES.keys()[0])


func _next_place() -> void:
	var names := PLACES.keys()
	_enter(names[(names.find(place_button.text) + 1) % names.size()])


func _enter(place: String) -> void:
	place_button.text = place
	stage.scene_file = PLACES[place]
	stage.hour = -1.0
	# Whole zoom steps keep every pixel square.
	stage.scale = Vector2.ONE * floorf(720.0 / stage.size.y)
	get_window().content_scale_size = Vector2i(stage.size * stage.scale)
	body.position = stage.instance_position("hero")
	body.velocity = Vector2.ZERO
	floor_y = body.position.y
	$Stage/Floor.position.y = floor_y
	slider.value = stage.current_hour()


func _physics_process(delta: float) -> void:
	var direction := Input.get_axis("ui_left", "ui_right")
	body.velocity.x = direction * SPEED
	body.velocity.y += GRAVITY * delta
	if body.is_on_floor() and (Input.is_action_pressed("ui_up") or Input.is_action_pressed("ui_accept")):
		body.velocity.y = -JUMP
	body.move_and_slide()
	body.position.x = clampf(body.position.x, 20.0, stage.size.x - 20.0)
	if direction != 0.0:
		flip = direction < 0.0
	stage.place("hero", body.position.round(), flip, floor_y)


func _process(_delta: float) -> void:
	stage.hour = slider.value
	var minutes := roundi(slider.value * 60.0) % 1440
	clock.text = "%02d:%02d" % [floori(minutes / 60.0), minutes % 60]
