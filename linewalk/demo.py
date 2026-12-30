"""Demo only: create the pretend factories and let their time move on."""

import json
from datetime import timedelta

from demo_factory import world
from demo_factory.export import AALBACH, DAY0, PUNE, write

from .importer import bring_in, data_folder

PLANTS = {"pune": (PUNE, 1), "aalbach": (AALBACH, 2)}
STEP = 14


def state_file(factory):
    return data_folder() / f"{factory}.state.json"


def create(factory):
    plant, seed = PLANTS[factory]
    write(data_folder() / factory, plant, seed)
    state_file(factory).write_text(json.dumps({"today": world.TODAY}))


def can_move(factory):
    return state_file(factory).exists() and json.loads(state_file(factory).read_text())["today"] + STEP <= world.HORIZON


def move_on(factory, approved):
    """Play two more weeks with the approved actions in place, and once more without them to compare."""
    plant, seed = PLANTS[factory]
    today = json.loads(state_file(factory).read_text())["today"]
    then = today + STEP
    serviced, blocked, repaired = {}, {}, {}
    for a in approved:
        day = (a["works_from"] - DAY0.replace(tzinfo=a["works_from"].tzinfo)) / timedelta(days=1)
        if a["kind"] == "service":
            serviced[plant["machines"].index(a["target"])] = day
        elif a["kind"] == "repair":
            repaired[plant["machines"].index(a["target"])] = day
        elif a["kind"] == "block_lot":
            blocked[int(a["target"][-4:])] = day
    write(data_folder() / factory, plant, seed, then, serviced, blocked, repaired)
    state_file(factory).write_text(json.dumps({"today": then}))
    bring_in(factory, data_folder() / factory)

    w = world.make_world(seed, machines=len(plant["machines"]), products=len(plant["products"]))

    def late(**actions):
        ran = world.run(w, **actions)
        due = [o for o in w.orders.values() if today < o.due <= then]
        return sum(world.calendar(ran.ship[o.n]) > world.calendar(o.due) for o in due), len(due)

    with_actions, due = late(serviced=serviced, blocked=blocked, repaired=repaired)
    return dict(orders_due=due, late_with=with_actions, late_without=late()[0])
