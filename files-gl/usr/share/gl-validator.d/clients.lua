-- Without a validator GL's dispatcher only lets letters, digits and a few signs through: a name like "Anna's phone" would
-- be rejected. rpc/clients checks the value itself.
return {
    set_info = {
        alias = ".-"
    }
}
