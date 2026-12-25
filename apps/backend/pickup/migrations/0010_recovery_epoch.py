import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("pickup", "0009_school_records"),
        ("identity", "0005_session_epoch"),
        ("school_roster", "0002_importbatch_enrollment"),
    ]
    operations = [
        migrations.AddField(
            model_name="token",
            name="epoch",
            field=models.PositiveBigIntegerField(default=1),
        ),
        migrations.CreateModel(
            name="RecoveryState",
            fields=[
                (
                    "id",
                    models.PositiveSmallIntegerField(default=1, primary_key=True, serialize=False),
                ),
                ("epoch", models.PositiveBigIntegerField(default=1)),
                ("door_suspended", models.BooleanField(default=False)),
                ("suspended_reason", models.CharField(default="", max_length=120)),
                ("reconciled_sequence", models.PositiveBigIntegerField(default=0)),
                ("reconciled_digest", models.CharField(default="0" * 64, max_length=64)),
                ("reconciled_at", models.DateTimeField(null=True)),
                ("updated_at", models.DateTimeField()),
            ],
        ),
        migrations.CreateModel(
            name="ReconciledEpisodeBlock",
            fields=[
                ("episode_id", models.UUIDField(primary_key=True, serialize=False)),
                ("external_event_id", models.UUIDField(unique=True)),
                ("external_sequence", models.PositiveBigIntegerField()),
                ("external_kind", models.CharField(max_length=64)),
                ("reconciled_epoch", models.PositiveBigIntegerField()),
                ("reconciled_at", models.DateTimeField()),
                (
                    "student",
                    models.ForeignKey(
                        null=True,
                        on_delete=django.db.models.deletion.PROTECT,
                        to="school_roster.student",
                    ),
                ),
            ],
        ),
    ]
