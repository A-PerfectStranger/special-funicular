from pathlib import Path

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("pickup", "0011_recovery_commands"),
        ("notification_worker", "0004_device_hashes"),
    ]
    operations = [migrations.RunSQL(Path(__file__).with_suffix(".sql").read_text())]
