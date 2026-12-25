from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("identity", "0004_invitation")]
    operations = [
        migrations.AddField(
            model_name="session",
            name="epoch",
            field=models.PositiveBigIntegerField(default=1),
        ),
    ]
