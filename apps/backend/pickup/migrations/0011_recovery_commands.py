from pathlib import Path

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("pickup", "0010_recovery_epoch"),
        ("evidence", "0014_fixture_account_audit"),
    ]
    operations = [migrations.RunSQL(Path(__file__).with_suffix(".sql").read_text())]
