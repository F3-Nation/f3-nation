from f3_data_models.models import User


def test_is_email_verified_matches_the_drizzle_column():
    # users.is_email_verified: boolean, not null, default false.
    column = User.__table__.c.is_email_verified
    assert column.type.python_type is bool
    assert not column.nullable
    assert column.server_default is not None
    assert str(column.server_default.arg) == "false"
