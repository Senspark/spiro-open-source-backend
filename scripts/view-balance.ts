#!/usr/bin/env node
import 'dotenv/config';
import {servicesInitialize} from '../src/services/ServicesInitializer.js';
import {TokenType} from '../src/types/TokenType.js';

// Parse command line arguments
const args = process.argv.slice(2);

if (args.length !== 1) {
    console.log('Usage: npm run balance:view -- <uid>');
    console.log('');
    console.log('Arguments:');
    console.log('  uid    User ID (positive integer)');
    console.log('');
    console.log('Examples:');
    console.log('  npm run balance:view -- 123');
    console.log('  npm run balance:view -- 456');
    process.exit(1);
}

const [uidArg] = args;

// Validate arguments
const uid = parseInt(uidArg, 10);
if (isNaN(uid) || uid <= 0) {
    console.error('Error: uid must be a positive integer');
    process.exit(1);
}

async function viewUserBalance() {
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
        // Get user by UID for user details
        console.log(`\n🔍 Fetching user with UID ${uid}...`);
        const userR = await services.userControllerService.getUserByUid(uid);
        if (userR.isErr()) {
            console.error(`❌ Failed to get user with UID ${uid}:`, userR.error.message);
            console.error('   Make sure the user exists in the database.');
            process.exit(1);
        }

        const user = userR.value;
        console.log(`✅ Found user: ${user.username}`);

        // Show user details
        console.log('\n👤 User Details:');
        console.log(`   Username: ${user.username}`);
        console.log(`   UID: ${user.uid}`);
        console.log(`   Nickname: ${user.nickname || 'None'}`);
        console.log(`   Created: ${user.createdAt.toISOString()}`);
        console.log(`   Last Login: ${user.lastLoginAt?.toISOString() || 'Never'}`);
        console.log(`   Last Logout: ${user.lastLogoutAt?.toISOString() || 'Never'}`);

        // Get balance directly from database
        console.log('\n🔄 Getting current balance from database...');
        const balanceR = await services.userBalanceService.getBalance(uid);
        if (balanceR.isErr()) {
            console.error('❌ Failed to get balance:', balanceR.error.message);
            process.exit(1);
        }

        const balances = balanceR.value;

        // Show current balances in a nice table format
        console.log('\n💰 Current Balances:');
        console.log('┌─────────────────┬─────────────────────┐');
        console.log('│ Token Type      │ Balance             │');
        console.log('├─────────────────┼─────────────────────┤');

        for (const [type, balance] of balances.entries()) {
            const typeName = type.toUpperCase();
            const formattedBalance = balance.toLocaleString().padStart(19);
            console.log(`│ ${typeName.padEnd(15)} │ ${formattedBalance} │`);
        }
        console.log('└─────────────────┴─────────────────────┘');

        // Show total value (if you want to assign relative values)
        const totalTokens = Array.from(balances.values()).reduce((sum, balance) => sum + balance, 0);
        console.log(`\n📊 Total Tokens: ${totalTokens.toLocaleString()}`);

        // Show which balances are non-zero
        const nonZeroBalances = Array.from(balances.entries()).filter(([, balance]) => balance > 0);
        if (nonZeroBalances.length > 0) {
            console.log('\n✨ Non-zero balances:');
            nonZeroBalances.forEach(([type, balance]) => {
                const symbol = type === TokenType.STAR_CORE ? '⭐' :
                    type === TokenType.SPIRIT ? '👻' :
                        type === TokenType.TOKEN ? '🟡' : '🔵';
                console.log(`   ${symbol} ${type}: ${balance.toLocaleString()}`);
            });
        } else {
            console.log('\n💸 All balances are zero');
        }
        console.log('\n👋 Script completed');
        process.exit(0);

    } catch (error) {
        console.error('❌ Unexpected error:', error);
        process.exit(1);
    }
}

// Run the script
viewUserBalance().catch((error) => {
    console.error('❌ Fatal error:', error);
    process.exit(1);
});