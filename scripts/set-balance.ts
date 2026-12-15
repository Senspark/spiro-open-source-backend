#!/usr/bin/env node
import 'dotenv/config';
import {servicesInitialize} from '../src/services/ServicesInitializer.js';
import {TokenType} from '../src/types/TokenType.js';
import {TransactionDescription, ZERO_UUID} from '../src/types/TransactionDescription.js';

// Parse command line arguments
const args = process.argv.slice(2);

if (args.length !== 3) {
    console.log('Usage: npm run balance:set -- <uid> <token_type> <amount>');
    console.log('');
    console.log('Arguments:');
    console.log('  uid          User ID (positive integer)');
    console.log('  token_type   Token type: star, spirit, token');
    console.log('  amount       New balance amount (non-negative integer)');
    console.log('');
    console.log('Examples:');
    console.log('  npm run balance:set -- 123 star 1000000');
    console.log('  npm run balance:set -- 456 spirit 50000');
    console.log('  npm run balance:set -- 789 token 100');
    process.exit(1);
}

const [uidArg, tokenTypeArg, amountArg] = args;

// Validate arguments
const uid = parseInt(uidArg, 10);
if (isNaN(uid) || uid <= 0) {
    console.error('Error: uid must be a positive integer');
    process.exit(1);
}

let amount = parseInt(amountArg, 10);
if (isNaN(amount)) {
    console.error('Error: amount must be a non-negative integer');
    process.exit(1);
}

// Map token type string to TokenType enum
const tokenTypeMap: Record<string, TokenType> = {
    'star': TokenType.STAR_CORE,
    'spirit': TokenType.SPIRIT,
    'token': TokenType.TOKEN,
};

const tokenType = tokenTypeMap[tokenTypeArg.toLowerCase()];
if (!tokenType) {
    console.error(`Error: Invalid token type "${tokenTypeArg}". Valid types: star, spirit, token`);
    process.exit(1);
}

async function updateUserBalance() {
    console.log('🚀 Initializing services...');

    // Initialize services
    const servicesR = await servicesInitialize();
    if (servicesR.isErr()) {
        console.error('❌ Failed to initialize services:', servicesR.error.message);
        process.exit(1);
    }

    const services = servicesR.value;
    console.log('✅ Services initialized successfully');

    try {
        // Get current balance
        console.log(`\n🔍 Getting current balance for UID ${uid}...`);
        const currentBalanceR = await services.userBalanceService.getBalance(uid);
        if (currentBalanceR.isErr()) {
            console.error(`❌ Failed to get balance for UID ${uid}:`, currentBalanceR.error.message);
            process.exit(1);
        }

        const currentBalances = currentBalanceR.value;
        const currentBalance = currentBalances.get(tokenType) || 0;
        console.log(`✅ Current ${tokenType} balance: ${currentBalance.toLocaleString()}`);

        // Show current balances
        console.log('\n📊 Current balances:');
        for (const [type, balance] of currentBalances.entries()) {
            console.log(`  ${type}: ${balance.toLocaleString()}`);
        }

        // Calculate delta for the update
        const delta = amount - currentBalance;
        console.log(`\n🔄 Updating ${tokenType} balance from ${currentBalance.toLocaleString()} to ${amount.toLocaleString()} (delta: ${delta >= 0 ? '+' : ''}${delta.toLocaleString()})...`);

        // Update balance using addBalance with delta
        const updateR = await services.userBalanceService.addBalance(
            uid,
            [[tokenType, delta]],
            ZERO_UUID,
            TransactionDescription.ADMIN_ADJUSTMENT
        );
        if (updateR.isErr()) {
            console.error(`❌ Failed to update balance:`, updateR.error.message);
            process.exit(1);
        }

        console.log(`✅ Balance updated successfully!`);

        // Get updated balances
        const updatedBalanceR = await services.userBalanceService.getBalance(uid);
        if (updatedBalanceR.isErr()) {
            console.error(`❌ Failed to get updated balance:`, updatedBalanceR.error.message);
            process.exit(1);
        }

        const updatedBalances = updatedBalanceR.value;

        // Show updated balances
        console.log('\n🎉 New balances:');
        for (const [type, balance] of updatedBalances.entries()) {
            const isChanged = type === tokenType;
            const prefix = isChanged ? '  ✨' : '  ';
            console.log(`${prefix} ${type}: ${balance.toLocaleString()}${isChanged ? ' (CHANGED)' : ''}`);
        }

        console.log(`\n✅ Successfully updated ${tokenType} balance for UID ${uid}`);
        process.exit(0);

    } catch (error) {
        console.error('❌ Unexpected error:', error);
        process.exit(1);
    }
}

// Run the script
updateUserBalance().catch((error) => {
    console.error('❌ Fatal error:', error);
    process.exit(1);
});